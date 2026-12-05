import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {createRoleDocsTransport} from './special_role_docs_transport.mjs';
import {createRoleDocsStore} from './special_role_docs.mjs';
import {signRoleRecord,verifyRoleRecord} from './special_role_register.mjs';

test('fixed private Docs transport uses actual CAS API shape and fails closed on shared scope and lost reply',async()=>{
 const {privateKey,publicKey}=generateKeyPairSync('ed25519'),scope='stage',epoch='e1';
 const cfg={scope,epoch,publicKey};
 let envelope=signRoleRecord({version:1,scope,epoch,sequence:'1',previous:'0'.repeat(64),phase:'READY',snapshot:{revision:'107',roles:[]},intent:null,publishedAt:100},privateKey);
 let rev='v1',shared=false,lose=false,writes=0;
 const request=async(u,o)=>{
  assert.equal(o.redirect,'manual');assert.equal(o.headers.Authorization,'Bearer synthetic-role-token-value');
  if(u.hostname==='www.googleapis.com'){
   const name=u.pathname.split('/').at(-1);
   assert.ok(['folder-id','doc-id'].includes(name));assert.equal(o.method,'GET');
   return Response.json({id:name,mimeType:name==='folder-id'?'application/vnd.google-apps.folder':'application/vnd.google-apps.document',
    trashed:false,shared,ownedByMe:true,capabilities:{canEdit:true},permissions:[{id:'owner-id',type:'user',role:'owner'}],
    ...(name==='doc-id'?{parents:['folder-id']}:{})});
  }
  assert.equal(u.hostname,'docs.googleapis.com');
  if(o.method==='POST'){
   assert.equal(u.pathname,'/v1/documents/doc-id:batchUpdate');
   const b=JSON.parse(o.body);assert.deepEqual(b.writeControl,{requiredRevisionId:rev});
   envelope=JSON.parse(b.requests[1].insertText.text);rev='v'+(++writes+1);
   if(lose)throw Error('lost');
   return Response.json({documentId:'doc-id'});
  }
  const raw=JSON.stringify(envelope)+'\n';
  return Response.json({documentId:'doc-id',revisionId:rev,body:{content:[{startIndex:1,endIndex:raw.length+1,paragraph:{elements:[{textRun:{content:raw}}]}}]}});
 };
 const transport=createRoleDocsTransport({documentId:'doc-id',folderId:'folder-id',ownerPermissionId:'owner-id',accessToken:async()=>'synthetic-role-token-value',request});
 const store=createRoleDocsStore({...transport,...cfg});
 const before=await store.read();
 const next=signRoleRecord({...envelope.record,sequence:'2',previous:before.digest,publishedAt:101},privateKey);
 await store.cas(before.revisionId,before.digest,next);
 const ready=await store.read();assert.equal(ready.digest,verifyRoleRecord(next,cfg).digest);
 shared=true;await assert.rejects(store.read(),{code:'REGISTER_DOC_SCOPE'});shared=false;
 await assert.rejects(transport.getDocument('other-doc'),{code:'REGISTER_DOC_TARGET'});
 await assert.rejects(transport.batchUpdate('doc-id',{writeControl:{targetRevisionId:rev},requests:[]}),{code:'REGISTER_DOC_WRITE_SHAPE'});
 lose=true;
 const following=signRoleRecord({...next.record,sequence:'3',previous:ready.digest,publishedAt:102},privateKey);
 await assert.rejects(store.cas(ready.revisionId,ready.digest,following),{code:'REGISTER_DOC_NETWORK'});
 assert.equal((await store.read()).digest,verifyRoleRecord(following,cfg).digest);
 assert.equal(writes,2);
});
