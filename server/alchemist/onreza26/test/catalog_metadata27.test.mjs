import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import test from 'node:test';
import {handler} from '../compute.mjs';
import {digest} from '../core/contracts.mjs';
import {sign} from '../core/security.mjs';
import {fixture} from './support.mjs';

test('P22 edits an exact catalog card with current OWNER rights, CAS and durable receipts', async t => {
 const f=await fixture();
 t.after(f.close);
 await f.repo.migrate({packageMedia:true});
 await f.owner();
 const owner=f.claims(f.session);
 const reader=f.claims(await f.repo.restore(f.proof('synthetic-reader'),'reader-iid','reader-login',{allowNew:true}));
 const other=await f.repo.restore(f.proof('synthetic-admin'),'admin-iid','admin-login',{allowNew:true});
 await f.pool.query("UPDATE p22_stage26.authority SET role='ADMIN' WHERE uid=$1",[other.uid]);
 const snapshot=f.snapshot();
 const exact=snapshot.items[0];
 snapshot.items.push({...exact,contentId:'synthetic-unrelated'});
 const head=await f.repo.publish(owner,{requestId:'initial',snapshot,expectedRevision:0},{committedMedia:true});
 const server=createServer(handler({env:{P22_SERVICE_MODE:'NORMAL'},repository:f.repo,sessionKey:f.key,enabled:true,clock:f.clock,packageMedia:{}}));
 server.listen(0,'127.0.0.1');
 t.after(()=>server.close());
 await once(server,'listening');
 const base='http://127.0.0.1:'+server.address().port+'/_staging/catalog/';
 const post=async(path,body,claims=owner)=>{
  const response=await fetch(base+path,{method:'POST',
   headers:{Authorization:'Bearer '+sign(claims,f.key),'Content-Type':'application/json'},body:JSON.stringify(body)});
  return [response.status,await response.json()];
 };
 const edit={scope:snapshot.scope,contentId:exact.contentId,revisionId:exact.revisionId,
  expectedCatalogRevision:head.catalogRevision,expectedMetadataRevisionId:null,
  metadata:{authorDisplayName:'Автор',categoryIds:['training'],tags:['сон','фокус'],language:'ru'}};
 const preview=request=>post('metadata-preview',request);
 const apply=(request,claims)=>post('metadata-apply',request,claims);
 assert.deepEqual(await post('metadata-preview',edit,reader),[403,{error:'PUBLISH_DENIED'}]);
 assert.deepEqual(await preview({...edit,scope:'client:private'}),[403,{error:'SCOPE_DENIED'}]);
 assert.deepEqual(await preview({...edit,metadata:{...edit.metadata,storageId:'private-id'}}),
  [422,{error:'INVALID_CATALOG_METADATA'}]);
 const [previewStatus,prepared]=await preview(edit);
 assert.equal(previewStatus,200);
 assert.equal(prepared.preview.metadata.authorDisplayName,'Автор');
 assert.equal(await f.repo.readPublicCatalog(reader,{scope:edit.scope}).then(h=>h.snapshotId),head.snapshotId);
 const request={...edit,previewId:prepared.previewId,requestId:'change'};
 assert.deepEqual(await apply(request,f.claims(other)),[409,{error:'METADATA_PREVIEW_CHANGED'}]);
 assert.deepEqual(await apply({...request,metadata:{...edit.metadata,language:'en'}}),
  [409,{error:'METADATA_PREVIEW_CHANGED'}]);
 const [status,receipt]=await apply(request);
 assert.equal(status,200);
 assert.deepEqual(await apply(request),[200,receipt]);
 assert.deepEqual(await apply({...request,previewId:'f'.repeat(64)}),
  [409,{error:'IDEMPOTENCY_CONFLICT'}]);
 assert.deepEqual(await preview(edit),[409,{error:'REVISION_CONFLICT'}]);
 const [readStatus,current]=await post('snapshot',{scope:edit.scope,snapshotId:receipt.head.snapshotId},reader);
 assert.equal(readStatus,200);
 const [edited,unrelated]=current.snapshot.items;
 assert.deepEqual(edited,{...exact,...edit.metadata,metadataRevisionId:receipt.metadataRevisionId});
 assert.deepEqual(unrelated,snapshot.items[1]);
 assert.equal(receipt.head.snapshotHash,digest(current.snapshot));
 assert.equal(receipt.source,'authoritative-sql');
 assert.deepEqual([receipt.contentId,receipt.revisionId,receipt.requestId],[exact.contentId,exact.revisionId,'change']);
 assert.deepEqual(await preview({...edit,expectedCatalogRevision:2}),[409,{error:'METADATA_REVISION_CONFLICT'}]);
 const [,again]=await preview({...edit,expectedCatalogRevision:2,expectedMetadataRevisionId:edited.metadataRevisionId});
 assert.equal(again.preview.metadataRevisionId,edited.metadataRevisionId);
 await assert.rejects(f.repo.publish(owner,{requestId:'strip',expectedRevision:2,
  snapshot:{...current.snapshot,catalogRevision:3,items:snapshot.items}},{committedMedia:true}),
  {code:'METADATA_CAS_REQUIRED'});
 await f.repo.publish(owner,{requestId:'keep',expectedRevision:2,
  snapshot:{...current.snapshot,catalogRevision:3,items:[edited,{...unrelated,title:'Updated'}]}},{committedMedia:true});
 await f.repo.revoke(owner.sid);
 assert.deepEqual(await apply(request),[403,{error:'SESSION_REVOKED'}]);
});
