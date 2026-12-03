import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import test from 'node:test';
import {handler} from '../compute.mjs';
import {digest} from '../core/contracts.mjs';
import {sign} from '../core/security.mjs';
import {fixture} from './support.mjs';

test('atomic batch preview pins all metadata revisions and replays one SQL receipt after a lost response',async t=>{
 let failPhase=null;
 const f=await fixture({inject:async phase=>{
  if (phase===failPhase) {
   failPhase=null;
   throw Error('controlled failure');
  }
 }});
 t.after(f.close);
 await f.repo.migrate({packageMedia:true});
 await f.owner();
 const owner=f.claims(f.session);
 const reader=f.claims(await f.repo.restore(f.proof('synthetic-reader'),'reader-iid','reader-login',{allowNew:true}));
 const admin=await f.repo.restore(f.proof('synthetic-admin'),'admin-iid','admin-login',{allowNew:true});
 await f.pool.query("UPDATE p22_stage26.authority SET role='ADMIN' WHERE uid=$1",[admin.uid]);
 const snapshot=f.snapshot();
 const exact=snapshot.items[0];
 snapshot.items=[{...exact,contentId:'material-a'},{...exact,contentId:'material-b'},exact];
 const original=await f.repo.publish(owner,{requestId:'base',snapshot,expectedRevision:0},{committedMedia:true});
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
 const ok=async(...args)=>{
  const [status,data]=await post(...args);
  assert.equal(status,200,JSON.stringify(data));
  return data;
 };
 const reject=async(code,status,...args)=>assert.deepEqual(await post(...args),[status,{error:code}]);
 const metadata=title=>({authorDisplayName:title,categoryIds:['training'],tags:['focus'],language:'ru'});
 const edit={scope:snapshot.scope,expectedCatalogRevision:1,targets:[
  {contentId:'material-b',revisionId:exact.revisionId,expectedMetadataRevisionId:null,metadata:metadata('Автор Б')},
  {contentId:'material-a',revisionId:exact.revisionId,expectedMetadataRevisionId:null,metadata:metadata('Автор А')},
 ]};
 const preview='metadata-batch-preview',apply='metadata-batch-apply';
 await reject('PUBLISH_DENIED',403,preview,edit,reader);
 await reject('SCOPE_DENIED',403,preview,{...edit,scope:'client:private'});
 await reject('DUPLICATE_METADATA_TARGET',422,preview,{...edit,targets:[edit.targets[0],edit.targets[0]]});
 await reject('INVALID_CATALOG_METADATA',422,preview,{...edit,targets:[
  edit.targets[0],{...edit.targets[1],metadata:{...metadata('А'),privateStorageId:'hidden'}},
 ]});
 await reject('METADATA_REVISION_CONFLICT',409,preview,{...edit,targets:[
  {...edit.targets[0],expectedMetadataRevisionId:'a'.repeat(64)},edit.targets[1],
 ]});
 await reject('CATALOG_REVISION_NOT_CURRENT',409,preview,{...edit,targets:[
  {...edit.targets[0],revisionId:'stale'},edit.targets[1],
 ]});
 const prepared=await ok(preview,edit);
 assert.deepEqual(prepared.preview.targets.map(x=>x.contentId),['material-a','material-b']);
 assert.deepEqual(await ok(preview,{...edit,targets:edit.targets.toReversed()}),prepared);
 assert.equal(prepared.preview.snapshotId,original.snapshotId);
 assert.equal(prepared.preview.targets.every(x=>x.changed&&x.sha256===exact.sha256),true);
 assert.deepEqual(await f.repo.readPublicCatalog(reader,{scope:edit.scope}),original);
 const request={...edit,previewId:prepared.previewId,requestId:'batch-one'};
 await reject('PUBLISH_DENIED',403,apply,request,reader);
 await reject('METADATA_PREVIEW_CHANGED',409,apply,request,f.claims(admin));
 await reject('METADATA_PREVIEW_CHANGED',409,apply,{...request,targets:[
  edit.targets[0],{...edit.targets[1],metadata:metadata('Подмена')},
 ]});
 failPhase='afterHeadBeforeOutbox';
 await reject('STAGING_UNAVAILABLE',503,apply,request);
 assert.deepEqual(await f.repo.readPublicCatalog(reader,{scope:edit.scope}),original);
 const originalRows=await f.pool.query('SELECT count(*)::int AS n FROM p22_stage26.snapshots');
 assert.equal(originalRows.rows[0].n,1);
 failPhase='afterCommit';
 await reject('STAGING_UNAVAILABLE',503,apply,request);
 const receipt=await ok(apply,request);
 assert.equal(receipt.head.catalogRevision,2);
 assert.deepEqual(receipt.targets,prepared.preview.targets);
 assert.deepEqual(await ok(apply,{...request,targets:request.targets.toReversed()}),receipt);
 await reject('IDEMPOTENCY_CONFLICT',409,apply,{...request,previewId:'b'.repeat(64)});
 await reject('REVISION_CONFLICT',409,preview,edit);
 const saved=await f.repo.readPublicCatalog(reader,{scope:edit.scope,snapshotId:receipt.head.snapshotId});
 assert.equal(digest(saved),receipt.head.snapshotHash);
 assert.equal(saved.items[2].contentId,exact.contentId);
 assert.deepEqual(saved.items[2],exact);
 for (const [index,target] of receipt.targets.entries()) {
  assert.deepEqual(saved.items[index],{
   ...snapshot.items[index],...target.metadata,metadataRevisionId:target.metadataRevisionId,
  });
 }
 assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM p22_stage26.outbox WHERE key='head:client:public'")).rows[0].n,2);
 const same={...edit,expectedCatalogRevision:2,targets:receipt.targets.map(item=>({
  contentId:item.contentId,revisionId:item.revisionId,
  expectedMetadataRevisionId:item.metadataRevisionId,metadata:item.metadata,
 }))};
 const unchanged=await ok(preview,same);
 assert.equal(unchanged.preview.targets.some(x=>x.changed),false);
 assert.deepEqual((await ok(apply,{...same,previewId:unchanged.previewId,requestId:'no-change'})).head,receipt.head);

 const single={scope:edit.scope,expectedCatalogRevision:2,...same.targets[0],metadata:metadata('Одиночная правка')};
 const singlePreview=await ok('metadata-preview',single);
 const singleReceipt=await ok('metadata-apply',{...single,previewId:singlePreview.previewId,requestId:'single'});
 await reject('REVISION_CONFLICT',409,apply,{...same,previewId:unchanged.previewId,requestId:'stale-batch'});
 const afterSingle=await f.repo.readPublicCatalog(reader,{scope:edit.scope,snapshotId:singleReceipt.head.snapshotId});
 assert.deepEqual(afterSingle.items.slice(1),saved.items.slice(1));
 await f.repo.revoke(owner.sid);
 await reject('SESSION_REVOKED',403,apply,request);
});
