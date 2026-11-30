import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import test from 'node:test';
import {fixture} from './support.mjs';
import {captureCatalogArchive,inspectCatalogArchive} from '../research/catalog_archive27.mjs';

test('encrypted SQL catalog archive verifies private readback and recreates an exact HEAD in isolated PostgreSQL',async t=>{
 const source=await fixture();
 t.after(source.close);
 await source.owner();
 const claims=source.claims(source.session);
 const snapshot=source.snapshot();
 const head=await source.repo.publish(claims,{requestId:'source',snapshot,expectedRevision:0});
 const key=randomBytes(32);
 let encrypted;
 const destination={
  privateVerified:true,
  async put(bytes,metadata) {
   assert.equal(metadata.bytes,bytes.length);
   encrypted=Buffer.from(bytes);
   return {id:'isolated-archive'};
  },
  async read(){return encrypted;},
 };
 await assert.rejects(captureCatalogArchive(source.repo,claims,key,{...destination,privateVerified:false}),
  {code:'PRIVATE_BACKUP_DESTINATION_REQUIRED'});
 const reader=await source.repo.restore(source.proof('synthetic-reader'),'archive-reader','login',{allowNew:true});
 await assert.rejects(captureCatalogArchive(source.repo,source.claims(reader),key,destination),
  {code:'CATALOG_ARCHIVE_DENIED'});
 const receipt=await captureCatalogArchive(source.repo,claims,key,destination);
 assert.equal(receipt.integrityVerified,true);
 assert.equal(receipt.restoreVerified,false);
 assert.equal(encrypted.includes(Buffer.from(snapshot.items[0].title)),false);
 const restored=inspectCatalogArchive(encrypted,key);
 assert.deepEqual(restored.head,head);
 assert.equal(restored.scope,'p22-catalog-only-v1');
 const broken=Buffer.from(encrypted);
 broken[broken.length-1]^=1;
 assert.throws(()=>inspectCatalogArchive(broken,key),{code:'BACKUP_AUTH_OR_INTEGRITY'});
 const isolated=await fixture();
 t.after(isolated.close);
 await isolated.owner();
 const isolatedClaims=isolated.claims(isolated.session);
 const reconstructed=await isolated.repo.publish(isolatedClaims,{
  requestId:'restore-synthetic',snapshot:restored.snapshot,expectedRevision:0,
 });
 assert.deepEqual(reconstructed,head);
 assert.deepEqual(await isolated.repo.readPublicCatalog(isolatedClaims,{
  scope:'client:public',snapshotId:head.snapshotId,
 }),snapshot);
 assert.notEqual(source.session.uid,isolated.session.uid);
});
