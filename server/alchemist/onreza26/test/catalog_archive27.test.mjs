import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import test from 'node:test';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import backup from '../../experimental/backup22.cjs';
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

test('encrypted catalog media archive keeps exact aliases, refuses corrupt bytes and restores the blob in isolation',async t=>{
 const source=await fixture();
 t.after(source.close);
 await source.repo.migrate({packageMedia:true});
 await source.owner();
 const claims=source.claims(source.session), bytes=Buffer.from('synthetic archive bytes');
 const sha256=createHash('sha256').update(bytes).digest('hex');
 const descriptor={revisionId:'r1',sha256,mime:'audio/wav',byteLength:bytes.length,dependencies:[]};
 const items=['track-archive-a','track-archive-b'].map(contentId=>({...descriptor,contentId}));
 for(const row of items) {
  await source.pool.query('INSERT INTO p22_stage26.published_media VALUES ($1,$2,$3,$4,$5,$6)',
   [row.contentId,row.revisionId,sha256,bytes.length,row.mime,'fixture-private-object']);
 }
 const snapshot={...source.snapshot(),items};
 const head=await source.repo.publish(claims,{snapshot,requestId:'archive-media',expectedRevision:0},{committedMedia:true});
 let encrypted,writes=0,reads=0,corrupt=true;
 const destination={privateVerified:true,
  async put(data){ encrypted=Buffer.from(data); writes++; return {id:'archive-media'}; },
  async read(){ return encrypted; },
 };
 const mediaStore={async readRange(id,file,offset,length){
  reads++;
  assert.equal(id,'fixture-private-object');
  assert.equal(file.sha256,sha256);
  assert.equal(offset,0); assert.equal(length,bytes.length);
  return corrupt?Buffer.alloc(length):bytes;
 }};
 const key=randomBytes(32);
 await assert.rejects(captureCatalogArchive(source.repo,claims,key,destination,{mediaStore}),{code:'CATALOG_ARCHIVE_MEDIA_HASH'});
 assert.equal(writes,0);
 corrupt=false;
 const receipt=await captureCatalogArchive(source.repo,claims,key,destination,{mediaStore});
 assert.equal(reads,2);
 assert.equal(writes,1);
 assert.equal(receipt.integrityVerified,true);
 assert.equal(receipt.restoreVerified,false);
 assert.equal(encrypted.includes(bytes),false);
 const verified=inspectCatalogArchive(encrypted,key);
 assert.equal(verified.scope,'p22-catalog-media-v1');
 assert.deepEqual(verified.head,head);
 assert.deepEqual(verified.snapshot,snapshot);
 const root=await mkdtemp(join(tmpdir(),'p22-media-archive-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const restored=join(root,'isolated');
 assert.equal(backup.restoreIsolated(encrypted,key,restored).files,1);
 assert.deepEqual(await readFile(join(restored,'media',sha256)),bytes);
 assert.throws(()=>backup.restoreIsolated(encrypted,key,restored),{code:'RESTORE_DESTINATION_EXISTS'});
});
