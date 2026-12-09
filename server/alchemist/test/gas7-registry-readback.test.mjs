import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolveRegistryPlan} from '../../../scripts/alchemist/script-acl.mjs';
const doc='1CoUcj9w8ckWN7CvphAKUH0Zi-PTUhk7G7zoyQuH0jN4',parent='0ABrLaZRM6rT6Uk9PVA';
const base='https://www.googleapis.com/drive/v3/files/'+doc;
const readerEmail='alchemic-registry-reader@sulfi-p22-drive.iam.gserviceaccount.com';
const identity={email:'fixture-owner@example.test',email_verified:true,sub:'fixture-google-sub',iss:'accounts.google.com'};
const owner={id:'fixture-owner-permission',type:'user',role:'owner',emailAddress:identity.email};
const reader={id:'fixture-reader-permission',type:'user',role:'reader',emailAddress:readerEmail};
const file={id:doc,mimeType:'application/vnd.google-apps.document',parents:[parent],trashed:false,ownedByMe:true,capabilities:{canEdit:true},owners:[{emailAddress:identity.email,permissionId:owner.id}]};
const plan=()=>({ownerUid:'fixture-uid',genesisOperationId:'fixture-genesis',verificationRef:null,profile:{mode:'MVP_MANUAL',targetRef:'fixture-target',authority:{documentId:doc,parentId:parent,scope:'fixture-scope',epoch:'fixture-epoch',ownerPermissionId:null,readerPermissionId:null,ownerSubject:null}},providerRead:null,providerWrite:null});
function client({metadata=file,pages=[{permissions:[owner,reader]}],error}={}){
 const calls=[];
 return {calls,request:async q=>{calls.push(q);assert.ok(q.url===base||q.url===base+'/permissions');assert.equal(q.method,undefined);if(error)throw error;if(q.url===base)return {data:metadata};return {data:pages[calls.filter(x=>x.url.endsWith('/permissions')).length-1]};}};
}
test('exact live owner/reader readback resolves only approved missing fields, stable on retry',async()=>{
 const input=plan(),before=structuredClone(input),api=client({pages:[{permissions:[owner],nextPageToken:'next'},{permissions:[reader]}]});
 const result=await resolveRegistryPlan(api,identity,input);
 assert.deepEqual(input,before);assert.equal(api.calls.length,3);assert.equal(api.calls[2].params.pageToken,'next');
 assert.equal(result.profile.authority.ownerPermissionId,owner.id);assert.equal(result.profile.authority.readerPermissionId,reader.id);assert.equal(result.profile.authority.ownerSubject,identity.sub);assert.match(result.verificationRef,/^registry-acl-[a-f0-9]{64}$/);
 assert.equal(result.ownerUid,input.ownerUid);assert.equal(result.genesisOperationId,input.genesisOperationId);assert.equal(result.profile.authority.scope,input.profile.authority.scope);assert.deepEqual(await resolveRegistryPlan(client(),identity,result),result);
 assert.deepEqual(await resolveRegistryPlan(client({pages:[{permissions:[reader,owner]}]}),{...identity,iss:'https://accounts.google.com'},input),result);
});
test('invalid fixed target and unverified identity stop before Google reads',async()=>{
 for(const bad of [{...identity,email_verified:false},{...identity,sub:''},{...identity,iss:'https://example.test'}]){const api=client();await assert.rejects(resolveRegistryPlan(api,bad,plan()),/OWNER_UNVERIFIED/);assert.equal(api.calls.length,0);}
 for(const change of [p=>p.profile.authority.documentId='other',p=>p.profile.authority.parentId='other',p=>p.profile.mode='MVP_OWNER_ONLY',p=>delete p.profile.authority.ownerPermissionId,p=>p.verificationRef='bad space']){const p=plan();change(p);const api=client();await assert.rejects(resolveRegistryPlan(api,identity,p),/PLAN_INVALID/);assert.equal(api.calls.length,0);}
});
test('file owner, fixed parent, edit rights, mime type and ownership must all match',async()=>{
 for(const metadata of [{...file,parents:['wrong']},{...file,trashed:true},{...file,driveId:'shared'},{...file,ownedByMe:false},{...file,capabilities:{canEdit:false}},{...file,mimeType:'text/plain'},{...file,owners:[{...file.owners[0],permissionId:'other'}]}])await assert.rejects(resolveRegistryPlan(client({metadata}),identity,plan()),/REGISTRY_(SCOPE|ACL)_DENIED/);
});
test('complete ACL must contain only exact owner and exact intended reader',async()=>{
 for(const permissions of [[owner],[owner,reader,{id:'x',type:'anyone',role:'reader'}],[owner,{...reader,role:'writer'}],[owner,{...reader,emailAddress:'other@example.test'}],[owner,{...reader,deleted:true}],[owner,{...reader,pendingOwner:true}],[owner,{...reader,view:'published'}],[owner,{...reader,id:owner.id}],[{...owner,emailAddress:'other@example.test'},reader]])await assert.rejects(resolveRegistryPlan(client({pages:[{permissions}]}),identity,plan()),/ACL_DENIED/);
 await assert.rejects(resolveRegistryPlan(client({pages:[{permissions:[owner,reader],nextPageToken:'p'},{permissions:[{id:'x',type:'group',role:'reader'}]}]}),identity,plan()),/ACL_DENIED/);
});
test('pagination failures and missing scope fail closed with sanitized errors',async()=>{
 await assert.rejects(resolveRegistryPlan(client({pages:[{permissions:[owner],nextPageToken:'p'},{permissions:[reader],nextPageToken:'p'}]}),identity,plan()),/ACL_CURSOR_LOOP/);
 await assert.rejects(resolveRegistryPlan(client({pages:[{nextPageToken:'p'}]}),identity,plan()),/ACL_INCOMPLETE/);
 await assert.rejects(resolveRegistryPlan(client({pages:Array.from({length:4},(_,i)=>({permissions:[],nextPageToken:'p'+i}))}),identity,plan()),/ACL_PAGE_LIMIT/);
 const sensitive=new Error('fixture-private-value');sensitive.response={status:403};await assert.rejects(resolveRegistryPlan(client({error:sensitive}),identity,plan()),{message:'GAS7_REGISTRY_HTTP_403'});
 await assert.rejects(resolveRegistryPlan(client({error:new Error('fixture-private-value')}),identity,plan()),{message:'GAS7_REGISTRY_READBACK_FAILED'});
});
test('existing non-null binding is compared, never silently replaced',async()=>{
 for(const key of ['ownerPermissionId','readerPermissionId','ownerSubject']){const p=plan();p.profile.authority[key]='wrong';await assert.rejects(resolveRegistryPlan(client(),identity,p),/BINDING_CONFLICT/);}
 const p=plan();p.verificationRef='wrong';await assert.rejects(resolveRegistryPlan(client(),identity,p),/BINDING_CONFLICT/);
});
