import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {Readable} from 'node:stream';
import {crc32,deflateRawSync} from 'node:zlib';
import test from 'node:test';
import yauzl from 'yauzl';
import {CapsuleProofs} from '../adapters/capsule_proof.mjs';
import {DriveBinaryStore} from '../adapters/drive_binary.mjs';
import {PackageAdmission} from '../adapters/package_admission.mjs';
import {PackageMedia} from '../adapters/package_media.mjs';
import {handler} from '../compute.mjs';
import {inspectCapsuleStream} from '../core/capsule_zip.mjs';
import {digest} from '../core/contracts.mjs';
import {sign} from '../core/security.mjs';
import {fixture} from './support.mjs';

const url=name=>new URL('fixtures/capsule-c4/'+name,import.meta.url);
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const zipDescriptor=bytes=>({sha256:sha(bytes),byteLength:bytes.length,mime:'application/zip'});
const inspect=(bytes,descriptor=zipDescriptor(bytes))=>inspectCapsuleStream(Readable.from(
 [bytes.subarray(0,142),bytes.subarray(142)]),descriptor);

test('proof recomputes real P22 archive roots and matches Flutter importer for schema 6–9',async ()=>{
 for (const name of ['a','b','db6','db7','db8']) {
  const zip=await readFile(url(name+'.zip'));
  const current=!name.startsWith('db');
  const witness=JSON.parse(await readFile(url(name+(current?'.json':'.roots.json')),'utf8'));
  const actual=await inspect(zip);
  assert.deepEqual(actual.roots,current?witness.capsuleRoots:witness,name);
  assert.equal(actual.databaseSchema,current?9:Number(name.slice(-1)));
  assert.match(actual.manifestId,/^[a-f0-9]{64}$/);
  assert.match(actual.closureHash,/^[a-f0-9]{64}$/);
  if (current) assert.deepEqual(zipDescriptor(zip),{sha256:witness.sha256,byteLength:witness.byteLength,mime:witness.mime});
 }
});

async function unpack(input) {
 const zip=await yauzl.fromBufferPromise(input);
 const entries=[];
 try {
  for await (const entry of zip.eachEntry()) {
   if (entry.fileName==='blobs/') continue;
   const chunks=[];
   for await (const chunk of await zip.openReadStreamPromise(entry)) chunks.push(chunk);
   entries.push({name:entry.fileName,data:Buffer.concat(chunks)});
  }
  return entries;
 } finally { zip.close(); }
}

function syntheticZip(entries) {
 const local=[],central=[];
 let offset=0,centralSize=0;
 for (const {name,data,method=0,expanded=data.length,mode=0,crc=crc32(data)} of entries) {
  const file=Buffer.from(name),contents=method===8?deflateRawSync(data):data;
  const header=Buffer.alloc(30),directory=Buffer.alloc(46);
  header.writeUInt32LE(0x04034b50,0);
  header.writeUInt16LE(20,4);
  header.writeUInt16LE(0x800,6);
  header.writeUInt16LE(method,8);
  header.writeUInt32LE(crc,14);
  header.writeUInt32LE(contents.length,18);
  header.writeUInt32LE(expanded,22);
  header.writeUInt16LE(file.length,26);
  directory.writeUInt32LE(0x02014b50,0);
  directory.writeUInt16LE(0x314,4);
  header.copy(directory,6,4,28);
  directory.writeUInt32LE((mode*65536)>>>0,38);
  directory.writeUInt32LE(offset,42);
  local.push(header,file,contents);
  central.push(directory,file);
  offset+=header.length+file.length+contents.length;
  centralSize+=directory.length+file.length;
 }
 const end=Buffer.alloc(22);
 end.writeUInt32LE(0x06054b50,0);
 end.writeUInt16LE(entries.length,8);
 end.writeUInt16LE(entries.length,10);
 end.writeUInt32LE(centralSize,12);
 end.writeUInt32LE(offset,16);
 return Buffer.concat([...local,...central,end]);
}

test('proof rejects malformed, traversing, duplicated, linked, oversized and changed ZIP entries',async ()=>{
 const source=await readFile(url('a.zip')),entries=await unpack(source);
 const manifest=entries.find(x=>x.name==='manifest.json'),blob=entries.find(x=>x!==manifest);
 await assert.rejects(inspect(Buffer.from('not a zip')),{code:'CAPSULE_ZIP_INVALID'});
 await assert.rejects(inspect(source.subarray(0,-1),zipDescriptor(source)),{code:'CAPSULE_OBJECT_MISMATCH'});
 await assert.rejects(inspect(syntheticZip([...entries,{...blob,name:'../escape'}])),{code:'CAPSULE_ZIP_INVALID'});
 await assert.rejects(inspect(syntheticZip([...entries,manifest])),{code:'CAPSULE_ZIP_ENTRY_INVALID'});
 await assert.rejects(inspect(syntheticZip([manifest,{...blob,mode:0xa000}])),{code:'CAPSULE_ZIP_ENTRY_INVALID'});
 await assert.rejects(inspect(syntheticZip([manifest,{...blob,method:8,expanded:0x20000001}])),{code:'CAPSULE_LIMIT'});
 await assert.rejects(inspect(syntheticZip([manifest,{...blob,crc:0}])),{code:'CAPSULE_ZIP_INTEGRITY'});
 await assert.rejects(inspect(syntheticZip([manifest,{...blob,data:Buffer.alloc(blob.data.length,9)}])),{code:'CAPSULE_BLOB_INTEGRITY'});
});

test('proof verifies manifest MAC-free digest, declared dependencies, IDs and public contents',async ()=>{
 const entries=await unpack(await readFile(url('b.zip')));
 const manifest=entries.find(x=>x.name==='manifest.json');
 const mutate=(edit,{recalculate=true}={})=>{
  const m=JSON.parse(manifest.data.toString('utf8'));
  edit(m);
  if (recalculate) {
   delete m.id;
   m.id=digest(m);
  }
  return syntheticZip(entries.map(entry=>entry===manifest?{...manifest,data:Buffer.from(JSON.stringify(m))}:entry));
 };
 await assert.rejects(inspect(mutate(m=>m.dependencies=[],{recalculate:false})),{code:'CAPSULE_MANIFEST_INTEGRITY'});
 await assert.rejects(inspect(mutate(m=>m.dependencies=[])),{code:'CAPSULE_DEPENDENCIES_MISMATCH'});
 await assert.rejects(inspect(mutate(m=>m.records.session_templates[0].id='other-id')),{code:'CAPSULE_MODEL_INVALID'});
 await assert.rejects(inspect(mutate(m=>m.records.diary_author.push({id:'private'}))),{code:'CAPSULE_PRIVATE_RECORDS'});
 await assert.rejects(inspect(mutate(m=>{
  const row=m.records.session_templates[0],value=JSON.parse(row.payload);
  const pin=value.plan.phases[0].children[0].sourceRevision;
  pin.revision=pin.digest='0'.repeat(64);
  row.payload=JSON.stringify(value);
 })),{code:'CAPSULE_DEPENDENCIES_MISMATCH'});
 await assert.rejects(inspect(mutate(m=>m.files[0].bytes++)),{code:'CAPSULE_BLOB_REFERENCE_MISMATCH'});
 await assert.rejects(inspect(mutate(m=>m.records.audio_assets.pop())),{code:'CAPSULE_BLOB_UNREFERENCED'});
 await assert.rejects(inspect(mutate(m=>{
  const row=m.records.module_definitions[0],value=JSON.parse(row.payload);
  value.items[0].audioAssetId='absent';
  row.payload=JSON.stringify(value);
 })),{code:'CAPSULE_DEPENDENCY_MISSING'});
});

test('publisher gate requires a scoped durable proof from the exact committed private object',async t=>{
 let failPhase=null;
 const f=await fixture({inject:async phase=>{
  if (failPhase===phase) {
   failPhase=null;
   throw Error('controlled failure');
  }
 }});
 t.after(f.close);
 await f.owner();
 await f.repo.migrate({packageMedia:true});
 let actor=f.claims(f.session);
 const reader=f.claims(await f.repo.restore(f.proof('synthetic-reader'),'reader-iid','reader-login',{allowNew:true}));
 const newOwner=f.claims(await f.repo.restore(f.proof(),'owner-other-iid','other-login',{allowNew:true}));
 const a=await readFile(url('a.zip'));
 const item=JSON.parse(await readFile(url('a.json'),'utf8'));
 const gate=new PackageAdmission(f.repo,{requireCommittedMedia:true});
 const driveId='test-private-blob',folderId='test-private-folder',permissionId='test-permission';
 const media=new PackageMedia(gate,async()=>({
  allocateId:async()=>driveId,
  begin:async()=>({fileId:driveId,privateSessionUrl:'https://synthetic.invalid/session'}),
  offerDirectUpload:()=>null,
  verifyDirectUpload:async(location,descriptor)=>{
   assert.equal(location.fileId,driveId);
   assert.deepEqual(zipDescriptor(a),{sha256:descriptor.sha256,byteLength:descriptor.byteLength,mime:descriptor.mime});
  },
 }),f.key);
 const operationId='capsule-upload';
 const fileDescriptor={...zipDescriptor(a),contentId:item.contentId,revisionId:item.revisionId};
 const manifest={schemaVersion:1,files:[fileDescriptor]};
 const manifestHash=digest(manifest);
 const request={scope:'client:public',operationId,item};
 let bodyGets=0,metadataGets=0,version='1',shared=false,mode='normal';
 const permissions=[{id:permissionId,type:'user',role:'owner'}];
 const drive=new DriveBinaryStore({
  folderId,ownerPermissionId:permissionId,accessToken:async()=> 'synthetic-drive-token-value',
  request:async(endpoint,options)=>{
   const uri=new URL(endpoint);
   assert.equal(uri.origin,'https://www.googleapis.com');
   assert.equal(options.redirect,'manual');
   if (uri.pathname.endsWith('/'+folderId)) {
    return Response.json({id:folderId,trashed:false,shared:false,permissions,
     mimeType:'application/vnd.google-apps.folder'});
   }
   assert.ok(uri.pathname.endsWith('/'+driveId));
   if (uri.searchParams.get('alt')==='media') {
    bodyGets++;
    if (mode==='offline') throw Error('controlled network');
    if (mode==='replace') version='2';
    if (mode==='revoke') await f.repo.revoke(actor.sid);
    return new Response(mode==='wrong-bytes'?Buffer.alloc(a.length,7):a);
   }
   metadataGets++;
   assert.ok(uri.searchParams.get('fields').endsWith(',version'));
   return Response.json({id:driveId,parents:[folderId],trashed:false,shared,permissions,
    mimeType:item.mime,size:String(a.length),sha256Checksum:item.sha256,version});
  },
 });
 const proofs=new CapsuleProofs(f.repo,async()=>drive);
 const publication={requestId:'publish-c4',snapshot:{...f.snapshot(),items:[item]},expectedRevision:0};
 assert.throws(()=>handler({repository:f.repo,capsuleProofs:proofs}),{code:'CAPSULE_CAPABILITY_REQUIRES_MEDIA'});
 const server=createServer(handler({repository:f.repo,packageGate:gate,packageMedia:media,
  capsuleProofs:proofs,enabled:true,clock:f.clock,sessionKey:f.key}));
 server.listen(0,'127.0.0.1');
 t.after(()=>server.close());
 await once(server,'listening');
 const publish=async(body=publication,claims=actor)=>{
  const response=await fetch('http://127.0.0.1:'+server.address().port+'/_staging/catalog/publish-committed',{
   method:'POST',headers:{Authorization:'Bearer '+sign(claims,f.key)},body:JSON.stringify(body),
  });
  return [response.status,await response.json()];
 };
 await assert.rejects(proofs.prepare(actor,request),{code:'CAPSULE_UPLOAD_PROOF_REQUIRED'});
 await gate.admit(actor,{operationId,direction:'upload',manifestHash,manifest});
 const transfer={operationId,manifestHash};
 const file={...transfer,contentId:item.contentId,revisionId:item.revisionId};
 await media.handle(actor,'open-upload',file);
 await media.handle(actor,'commit-upload',file);
 await assert.rejects(proofs.prepare(actor,request),{code:'CAPSULE_UPLOAD_PROOF_REQUIRED'});
 const uploadReceipt=await media.handle(actor,'finish-package',transfer);
 await assert.rejects(proofs.prepare(reader,request),{code:'PUBLISH_DENIED'});
 await assert.rejects(proofs.prepare(newOwner,request),{code:'CAPSULE_UPLOAD_PROOF_REQUIRED'});
 await assert.rejects(proofs.prepare(actor,{...request,scope:'client:private'}),{code:'SCOPE_DENIED'});
 const legacyHead=await f.repo.publish(actor,{...publication,requestId:'old-wire'},{committedMedia:true});
 assert.equal(legacyHead.catalogRevision,1);
 assert.deepEqual(await publish({...publication,requestId:'old-wire'}),[409,{error:'CAPSULE_PROOF_REQUIRED'}]);
 assert.deepEqual(await publish(),[409,{error:'CAPSULE_PROOF_REQUIRED'}]);
 assert.deepEqual(await publish({...publication,snapshot:{...publication.snapshot,items:[
  Object.fromEntries(Object.entries(item).filter(([key])=>key!=='capsuleRoots')),
 ]}}),[409,{error:'CAPSULE_PROOF_REQUIRED'}]);
 assert.equal(metadataGets,0);
 assert.equal(bodyGets,0);
 for (const changed of [{logicalId:'false-root'}, {revision:'0'.repeat(64),digest:'0'.repeat(64)}]) {
  const claim={...item,capsuleRoots:item.capsuleRoots.map(root=>({...root,...changed}))};
  await assert.rejects(proofs.prepare(actor,{...request,item:claim}),{code:'CAPSULE_ROOTS_MISMATCH'});
 }
 shared=true;
 await assert.rejects(proofs.prepare(actor,request),{code:'DRIVE_PRIVATE_SCOPE'});
 shared=false;
 mode='offline';
 await assert.rejects(proofs.prepare(actor,request),{code:'DRIVE_NETWORK'});
 mode='wrong-bytes';
 await assert.rejects(proofs.prepare(actor,request),{code:'CAPSULE_OBJECT_MISMATCH'});
 mode='replace';
 await assert.rejects(proofs.prepare(actor,request),{code:'CAPSULE_STORAGE_BINDING_CHANGED'});
 assert.deepEqual(await publish(),[409,{error:'CAPSULE_PROOF_REQUIRED'}]);
 mode='revoke';
 await assert.rejects(proofs.prepare(actor,request),{code:'SESSION_REVOKED'});
 actor=f.claims(await f.repo.restore(f.proof(),f.session.iid,'new-auth',{allowNew:true}));
 assert.deepEqual(await publish(),[409,{error:'CAPSULE_PROOF_REQUIRED'}]);
 mode='normal';
 failPhase='afterCommit';
 await assert.rejects(proofs.prepare(actor,request),/controlled failure/);
 const n=bodyGets;
 const restarted=new CapsuleProofs(f.repo,async()=>drive);
 const proof=await restarted.prepare(actor,request);
 assert.equal(bodyGets,n);
 assert.equal(proof.transferReceiptId,uploadReceipt.receiptId);
 assert.equal(proof.zipSha256,item.sha256);
 assert.deepEqual(proof.roots,item.capsuleRoots);
 assert.equal(JSON.stringify(proof).includes(driveId),false);
 const first=await publish();
 assert.equal(first[0],200,JSON.stringify(first));
 assert.deepEqual(await publish(),first);
 version='3';
 await assert.rejects(restarted.prepare(actor,request),{code:'CAPSULE_STORAGE_BINDING_CHANGED'});
 assert.deepEqual(await publish(),[409,{error:'CAPSULE_STORAGE_BINDING_CHANGED'}]);
 version='2';
 await f.pool.query("UPDATE p22_stage26.published_media SET drive_file_id='other-source'");
 assert.equal((await publish())[0],409);
 await f.pool.query('UPDATE p22_stage26.published_media SET drive_file_id=$1',[driveId]);
 await f.repo.revoke(actor.sid);
 await assert.rejects(restarted.prepare(actor,request),{code:'SESSION_REVOKED'});
 assert.deepEqual(await publish(),[403,{error:'SESSION_REVOKED'}]);
});
