import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import test from 'node:test';
import {PackageAdmission} from '../adapters/package_admission.mjs';
import {PackageMedia} from '../adapters/package_media.mjs';
import {digest} from '../core/contracts.mjs';
import {fixture} from './support.mjs';

const bytes=Buffer.from('p22 sample bytes');
const sha256=createHash('sha256').update(bytes).digest('hex');
const file={contentId:'track-1',revisionId:'r1',sha256,byteLength:bytes.length,mime:'audio/wav'};
const alias={...file,contentId:'track-2'};
const ref=({contentId,revisionId,sha256})=>({contentId,revisionId,sha256});
const course={contentId:'course-1',revisionId:'c1',sha256:'b'.repeat(64),dependencies:[ref(file),ref(alias)]};
const manifest=(operationId,direction,head)=>{
 const value={schemaVersion:1,files:[file,alias],...(head?{root:ref(course)}:{})};
 return {operationId,direction,manifest:value,manifestHash:digest(value),...(head?{snapshotId:head.snapshotId}:{})};
};
const packageRef=({operationId,manifestHash})=>({operationId,manifestHash});
const fileRef=(op,descriptor=file)=>({...packageRef(op),contentId:descriptor.contentId,revisionId:descriptor.revisionId});

test('durable package upload receipt enables a course snapshot and authorized protected reads after restart',async t=>{
 const f=await fixture();
 t.after(f.close);
 await f.repo.migrate({packageMedia:true});
 await f.repo.migrate({packageMedia:true});
 await f.owner();
 const owner=f.claims(f.session);
 const reader=f.claims(await f.repo.restore(f.proof('synthetic-reader'),'reader-iid','read-login',{allowNew:true}));
 const gate=new PackageAdmission(f.repo,{requireCommittedMedia:true});
 const key=randomBytes(32);
 let allocations=0,openings=0,verifiedReads=0,reads=0,uploaded=false;
 const store={
  allocateId:async()=>{allocations++;return 'file-allocated';},
  begin:async(_descriptor,id)=>{openings++;return {fileId:id,privateSessionUrl:'https://private.example/?session_crd=fixture-private'};},
  offerDirectUpload:(_location,_file,grant)=>({...grant,url:'https://transfer.example/?upload_id=fixture'}),
  async upload(location,descriptor,offset,body) {
   assert.equal(location.fileId,'file-allocated');
   assert.ok(location.privateSessionUrl.includes('fixture-private'));
   assert.equal(descriptor.sha256,sha256);
   if (offset!==undefined) {assert.deepEqual(body,bytes);uploaded=true;}
   return {offset:uploaded?bytes.length:0,committed:uploaded};
  },
  verifyDirectUpload:async(_location,descriptor)=>{
   assert.equal(descriptor.sha256,sha256);
   if (!uploaded) throw Object.assign(Error('pending'),{code:'DRIVE_FILE_NOT_FOUND'});
   verifiedReads++;
  },
  readRange:async(id,descriptor,offset,length)=>{
   assert.equal(id,'file-allocated');assert.equal(descriptor.sha256,sha256);reads++;
   return bytes.subarray(offset,offset+length);
  },
 };
 let media=new PackageMedia(gate,async()=>store,key);
 const snapshot={...f.snapshot(),items:[course,...[file,alias].map(item=>({...item,dependencies:[]}))]};
 const publish={requestId:'catalog-one',snapshot,expectedRevision:0};
 await assert.rejects(f.repo.publish(owner,publish,{committedMedia:true}),{code:'PACKAGE_MEDIA_NOT_COMMITTED'});
 const upload=manifest('upload-1','upload');
 await gate.admit(owner,upload);
 await assert.rejects(media.handle(reader,'open-upload',fileRef(upload)),{code:'PACKAGE_NOT_FOUND'});
 await assert.rejects(media.handle(owner,'finish-package',packageRef(upload)),{code:'PACKAGE_TRANSFER_INCOMPLETE'});
 const offer=await media.handle(owner,'open-upload',fileRef(upload));
 assert.equal(offer.directUpload.url,'https://transfer.example/?upload_id=fixture');
 const saved=(await f.pool.query('SELECT encrypted_session FROM p22_stage26.package_media')).rows[0];
 assert.ok(saved.encrypted_session && !saved.encrypted_session.includes('fixture-private'));
 media=new PackageMedia(gate,async()=>store,key);
 assert.deepEqual(await media.handle(owner,'open-upload',fileRef(upload,alias)),offer);
 assert.deepEqual([allocations,openings],[1,1]);
 await assert.rejects(media.handle(owner,'commit-upload',fileRef(upload)),{code:'DRIVE_FILE_NOT_FOUND'});
 await media.handle(owner,'upload-chunk',{...fileRef(upload),offset:0,bytes:bytes.toString('base64')});
 assert.equal((await media.handle(owner,'upload-offset',fileRef(upload,alias))).committed,true);
 assert.equal((await media.handle(owner,'commit-upload',fileRef(upload))).verified,true);
 assert.equal((await media.handle(owner,'commit-upload',fileRef(upload,alias))).verified,true);
 assert.equal(verifiedReads,1);
 await assert.rejects(gate.admit(owner,{...manifest('absent','upload'),renew:true}),{code:'PACKAGE_NOT_FOUND'});
 const expiring=manifest('expires','upload');
 await gate.admit(owner,expiring);
 f.advance(901);
 const renewedOwner=f.claims(await f.repo.restore(f.proof(),f.session.iid,'login-new',{allowNew:true}));
 const renewedReader=f.claims(await f.repo.restore(f.proof('synthetic-reader'),'reader-iid','read-new',{allowNew:true}));
 assert.equal((await gate.admit(renewedOwner,expiring)).state,'expired');
 assert.equal((await gate.admit(renewedOwner,{...expiring,renew:true})).state,'admitted');
 await gate.admit(renewedOwner,{...upload,renew:true});
 const sent=await media.handle(renewedOwner,'finish-package',packageRef(upload));
 assert.deepEqual(await media.handle(renewedOwner,'finish-package',packageRef(upload)),sent);
 const head=await f.repo.publish(renewedOwner,publish,{committedMedia:true});
 const download=manifest('download-1','download',head);
 await gate.admit(renewedReader,download);
 await assert.rejects(media.handle(renewedReader,'read-chunk',{...fileRef(download),offset:1,length:1}),{code:'PACKAGE_RANGE_INVALID'});
 const first=await media.handle(renewedReader,'read-chunk',{...fileRef(download),offset:0,length:3});
 assert.equal(first.bytes,bytes.subarray(0,3).toString('base64'));
 await assert.rejects(media.handle(renewedReader,'finish-package',packageRef(download)),{code:'PACKAGE_TRANSFER_INCOMPLETE'});
 const rest=await media.handle(renewedReader,'read-chunk',{...fileRef(download),offset:3,length:bytes.length-3});
 assert.deepEqual(Buffer.concat([Buffer.from(first.bytes,'base64'),Buffer.from(rest.bytes,'base64')]),bytes);
 for (const item of [file,alias]) assert.equal((await media.handle(renewedReader,'finish-download',fileRef(download,item))).verified,true);
 const received=await media.handle(renewedReader,'finish-package',packageRef(download));
 assert.deepEqual(await media.handle(renewedReader,'finish-package',packageRef(download)),received);
 assert.equal(reads,2);
 const cancelledAfterReceipt=await gate.lookup(renewedReader,{operationId:'download-1'},{cancel:true});
 assert.equal(cancelledAfterReceipt.state,'completed');
 assert.deepEqual(cancelledAfterReceipt.receipt,received);
 const unfinished=manifest('download-2','download',head);
 await gate.admit(renewedReader,unfinished);
 await gate.lookup(renewedReader,{operationId:'download-2'},{cancel:true});
 await assert.rejects(media.handle(renewedReader,'read-chunk',{...fileRef(unfinished),offset:0,length:1}),{code:'PACKAGE_NOT_ACTIVE'});
 const invalid={...snapshot,catalogRevision:2,items:[{...course,sha256:'c'.repeat(64)},...snapshot.items.slice(1)]};
 await assert.rejects(f.repo.publish(renewedOwner,{requestId:'catalog-two',snapshot:invalid,expectedRevision:1},{committedMedia:true}),{code:'CATALOG_MEDIA_REVISION_CONFLICT'});
});
