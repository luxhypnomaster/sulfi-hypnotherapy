import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,rm} from 'node:fs/promises';
import {randomBytes} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {PGlite} from '@electric-sql/pglite';
import test from 'node:test';
import {fixture} from './support.mjs';
import {hash,driveFixture} from './fixtures/drive_capsule_v2.mjs';
import {syntheticZip,unpack} from './fixtures/synthetic_zip.mjs';
import {handler} from '../compute.mjs';
import {CapsuleJobs} from '../adapters/capsule_jobs.mjs';
import {ContentV2} from '../adapters/content_v2.mjs';
import {PackageAdmission} from '../adapters/package_admission.mjs';
import {PackageMedia} from '../adapters/package_media.mjs';
import {CourseApi} from '../adapters/course.mjs';
import {BackupService} from '../adapters/backup_service.mjs';
import {BackupLedger} from '../adapters/backup_storage.mjs';
import {inspectCapsuleStream} from '../core/capsule_zip.mjs';
import {capturePostgres,restorePostgres} from '../adapters/backup_postgres.mjs';
import {digest} from '../core/contracts.mjs';
import {inspectMeta} from '../core/capsule_meta_v2.mjs';
import {sign} from '../core/security.mjs';
import {AdminV1} from '../adapters/admin_v1.mjs';

const scope='client:public',load=name=>readFile(new URL('fixtures/'+name,import.meta.url));
const postContent='/content/v2/',postProof='/capsules/v2/',transfer='/transfer/';
const fileNames=['shared.mp3','other.mp3','recording.m4a'];
const descriptor=(bytes,mime)=>({sha256:hash(bytes),byteLength:bytes.length,mime});
const templateFixtures=await Promise.all(['a','b'].map(async name=>JSON.parse((await unpack(await load('capsule-c4/'+name+'.zip')))
 .find(part=>part.name==='manifest.json').data)));
const media=await Promise.all(fileNames.map(async filename=>{
 const raw=await load('capsule-c5/'+filename),format=filename.split('.').at(-1);
 return {raw,format,file:descriptor(raw,format==='mp3'?'audio/mpeg':'audio/mp4')};
}));
function metaFixture(title,index,items) {
 const manifest=structuredClone(templateFixtures[index]);
 manifest.files=[];
 const content={};
 for (const [i,track] of manifest.records.audio_assets.entries()) {
  const {raw,format,file}=items[i];
  Object.assign(track,{contentHash:file.sha256,filePath:'capsule://'+file.sha256,fileSizeBytes:file.byteLength,format});
  manifest.files.push({path:'blobs/'+file.sha256,sha256:file.sha256,bytes:file.byteLength});
  content[file.sha256]=raw;
 }
 delete manifest.id;
 manifest.id=digest(manifest);
 return {meta:{title,manifest,files:items.map(x=>x.file)},content};
}
const X=metaFixture('Программа X',0,[media[0]]),Y=metaFixture('Программа Y',1,[media[0],media[1]]);
const Aac=metaFixture('Личная запись',0,[media[2]]);

async function setup(t,{enabled=true,inject,adminV1=false}={}) {
 const f=await fixture({inject});t.after(f.close);await f.owner();
 await f.repo.migrate({...enabled?{capsulesV2:true}:{packageMedia:true},adminV1});
 f.repo.adminV1=adminV1;
 const second=f.claims(await f.repo.restore(f.proof(),'owner-other-iid','owner-other-login',{allowNew:true}));
 const client=f.claims(await f.repo.restore(f.proof('synthetic-client'),'client-iid','client-login',{allowNew:true}));
 const drive=driveFixture(f.clock),store=async()=>drive.store;
 const packageGate=new PackageAdmission(f.repo,{requireCommittedMedia:true}),packageMedia=new PackageMedia(packageGate,store,f.key);
 const capsuleJobs=enabled?new CapsuleJobs(f.repo,store):null;
 const contentV2=enabled?new ContentV2(f.repo,packageGate,store):null;
 const courses=new CourseApi(f.repo,packageGate,{capsuleJobs,contentV2});
 const server=createServer(handler({env:{P22_SERVICE_MODE:'NORMAL'},repository:f.repo,sessionKey:f.key,enabled:true,clock:f.clock,
  packageGate,packageMedia,capsuleJobs,contentV2,courses,
  adminV1:adminV1?new AdminV1(f.repo,{key:f.key,eventsEnabled:true}):null})).listen(0,'127.0.0.1');
 await once(server,'listening');t.after(()=>server.close());
 let owner=f.claims(f.session);
 async function post(url,body,actor=owner,status=200) {
  const response=await fetch(`http://127.0.0.1:${server.address().port}/_staging${url}`,{method:'POST',
   headers:{Authorization:'Bearer '+sign(actor,f.key),'Content-Type':'application/json'},body:JSON.stringify(body)});
  const result=await response.json();
  assert.equal(response.status,status,`${url}: ${JSON.stringify(result)}`);
  return result;
 }
 const refresh=async()=>{owner=f.claims(await f.repo.restore(f.proof(),f.session.iid,'new-login-'+f.clock(),{allowNew:true}));};
 async function packet(plan,bytes,actor) {
  if (!plan.transfer) return null;
  const {operationId,manifestHash,manifest,direction}=plan.transfer;
  for (const {contentId,revisionId,sha256,byteLength} of manifest.files) {
   const ref={operationId,manifestHash,contentId,revisionId};
   if (direction==='upload') {
    const offer=await post(transfer+'open-upload',ref,actor);
    assert.ok(!JSON.stringify(offer).includes('session_crd'));
    assert.equal((await post(transfer+'upload-offset',ref,actor)).offset,0);
    const committed=await post(transfer+'upload-chunk',{...ref,offset:0,bytes:bytes[sha256].toString('base64')},actor);
    assert.equal(committed.offset,byteLength);
    assert.equal((await post(transfer+'commit-upload',ref,actor)).verified,true);
   } else {
    const result=await post(transfer+'read-chunk',{...ref,offset:0,length:byteLength},actor);
    assert.equal(result.sha256,sha256);
    bytes[sha256]=Buffer.from(result.bytes,'base64');
    assert.equal(hash(bytes[sha256]),sha256);
    assert.equal((await post(transfer+'finish-download',ref,actor)).verified,true);
   }
  }
  return (await post(transfer+'finish-package',{operationId,manifestHash},actor)).receiptId;
 }
 return {...f,post,drive,get actor(){return owner;},refresh,client,second,packet,capsuleJobs,contentV2};
}
const planRequest=(contentId,fixture,snapshotId=null,requestId=contentId)=>({scope,snapshotId,requestId,contentId,meta:fixture.meta});
const finalize=(p,transferReceiptId)=>({scope,operationId:p.operationId,planHash:p.planHash,transferReceiptId});
const installRequest=(p,id)=>({...finalize(p,id),localCommit:{pin:p.pin,files:p.meta.files,atomicCommit:true}});
async function publish(f,p,receiptId,expectedRevision) {
 await f.post(postContent+'prepare',finalize(p,receiptId));
 return f.post(postContent+'publish',{...finalize(p,receiptId),requestId:'publish-'+p.operationId,expectedRevision});
}

test('V2 is default off and standard admission cannot forge a V2 plan',async t=>{
 const f=await setup(t,{enabled:false});
 assert.equal((await f.post(postContent+'capabilities',{scope},f.client,404)).error,'NOT_FOUND');
 assert.equal((await f.post(postProof+'status',{requestId:'old'},undefined,404)).error,'NOT_FOUND');
 assert.equal((await f.post(transfer+'admit',{operationId:'p22-v2-lie'},undefined,403)).error,'V2_PLAN_REQUIRED');
 const schema=await f.pool.query("SELECT to_regclass('p22_stage26.v2_meta') AS meta");
 assert.equal(schema.rows[0].meta,null);
});

test('HTTP and SQL reuse exact valid MP3 X/Y and AAC-LC without ZIP, with stale/revoked/restore tests',async t=>{
 const f=await setup(t);
 const [common,other,aac]=media;
 assert.deepEqual(await f.post(postContent+'capabilities',{scope},f.client),{capabilities:['p22.files.v2','p22.courses.v2']});
 assert.equal((await f.post(postContent+'upload-plan',planRequest('X',X),f.client,403)).error,'PUBLISH_DENIED');
 assert.equal((await f.post(postContent+'upload-plan',{...planRequest('X',X),scope:'private'},undefined,403)).error,'SCOPE_DENIED');
 const planX=await f.post(postContent+'upload-plan',planRequest('X',X));
 assert.deepEqual(planX.missing,[common.file]);
 assert.equal((await f.post(postContent+'upload-plan',planRequest('concurrent',X),f.second,409)).error,'V2_BLOB_LEASE_HELD');
 assert.deepEqual(await f.post(postContent+'upload-plan',planRequest('X',X)),planX);
 assert.equal((await f.post(postContent+'prepare',finalize(planX,null),undefined,409)).error,'V2_TRANSFER_RECEIPT_REQUIRED');
 const tx=await f.packet(planX,X.content);
 assert.equal((await f.post(postContent+'publish',{...finalize(planX,tx),requestId:'premature',expectedRevision:0},undefined,409)).error,'V2_PREPARATION_REQUIRED');
 const px=await publish(f,planX,tx,0);
 const planY=await f.post(postContent+'upload-plan',planRequest('Y',Y,px.head.snapshotId));
 assert.deepEqual(planY.missing,[other.file]);assert.deepEqual(planY.reused,[common.file]);
 const stale=await f.post(postContent+'download-plan',{scope,requestId:'stale-x',snapshotId:px.head.snapshotId,pin:px.pin,present:[]},f.client);
 const ty=await f.packet(planY,Y.content);
 // Both reused and newly uploaded blobs can change metadata without changing bytes.
 const sharedObject=[...f.drive.objects.values()].find(object=>hash(object.bytes)===common.file.sha256);
 const otherObject=[...f.drive.objects.values()].find(object=>hash(object.bytes)===other.file.sha256);
 sharedObject.version='2'; otherObject.version=undefined;
 const oldBytes=otherObject.bytes;
 otherObject.bytes=Buffer.alloc(oldBytes.length,7);
 assert.equal((await f.post(postContent+'prepare',finalize(planY,ty),undefined,422)).error,'DRIVE_CHECKSUM_MISMATCH');
 otherObject.bytes=oldBytes;
 const py=await publish(f,planY,ty,1);
 const staleFile=stale.transfer.manifest.files[0];
 assert.equal((await f.post(transfer+'read-chunk',{operationId:stale.operationId,manifestHash:stale.transfer.manifestHash,
  contentId:staleFile.contentId,revisionId:staleFile.revisionId,offset:0,length:staleFile.byteLength},f.client,409)).error,'V2_HEAD_CHANGED');
 const program=plan=>plan.meta.roots[0].logicalId;
 const changed=await f.post('/catalog/snapshot',{scope,snapshotId:py.head.snapshotId},f.client);
 const fakeSnapshot={...changed.snapshot,catalogRevision:3,items:changed.snapshot.items.map(x=>x.contentId==='X'?{...x,capsuleV2:{...x.capsuleV2,closureHash:'f'.repeat(64)}}:x)};
 assert.equal((await f.post('/catalog/publish-committed',{requestId:'forge-v2',snapshot:fakeSnapshot,expectedRevision:2},undefined,409)).error,'V2_PUBLISH_REQUIRED');
 const course=await f.post('/course/publish-v2',{scope,courseId:'course',requestId:'course-pub',expectedCatalogRevision:2,
  expectedCourseRevisionId:null,definition:{title:'Курс',annotation:'',description:'',programs:[
   {stepId:'x',programId:program(planX),pin:px.pin},{stepId:'y',programId:program(planY),pin:py.pin}]}});
 const cp={scope,snapshotId:course.head.snapshotId,courseId:'course',courseRevisionId:course.courseRevisionId};
 const coursePlan=(stepId,requestId,present)=>({ ...cp,stepId,requestId,present});
 assert.equal((await f.post(postContent+'course-admit',coursePlan('y','too-early',[]),f.client,409)).error,'COURSE_PREVIOUS_INSTALL_REQUIRED');
 const cache={};
 const dx=await f.post(postContent+'course-admit',coursePlan('x','first-x',[]),f.client);
 sharedObject.version='3';
 const xd=await f.packet(dx,cache,f.client);
 sharedObject.version=undefined;
 assert.equal((await f.post(postContent+'install',installRequest(dx,xd),f.client)).status,'INSTALLED');
 const dy=await f.post(postContent+'course-admit',coursePlan('y','first-y',[common.file]),f.client);
 assert.deepEqual(dy.reused,[common.file]);assert.deepEqual(dy.missing,[other.file]);
 const yd=await f.packet(dy,cache,f.client);
 assert.equal((await f.post(postContent+'install',installRequest(dy,yd),f.client)).status,'INSTALLED');
 assert.deepEqual(f.drive.counts.writes,[common.file,other.file].map(({sha256,byteLength,mime})=>({hash:sha256,bytes:byteLength,mime})));
 assert.deepEqual(f.drive.counts.reads,f.drive.counts.writes);
 assert.deepEqual(cache[common.file.sha256],common.raw);assert.deepEqual(cache[other.file.sha256],other.raw);
 const all=await f.post(postContent+'course-admit',coursePlan('y','all-reuse',[common.file,other.file]),f.client);
 assert.equal(all.transfer,null);assert.equal((await f.post(postContent+'install',installRequest(all,null),f.client)).status,'INSTALLED');
 assert.equal(f.drive.counts.reads.length,2);
 delete cache[common.file.sha256];
 const loss=await f.post(postContent+'course-admit',coursePlan('y','after-loss',[other.file]),f.client);
 assert.deepEqual(loss.missing,[common.file]);
 assert.equal((await f.post(postContent+'install',installRequest(loss,await f.packet(loss,cache,f.client)),f.client)).status,'INSTALLED');
 const allUpload=await f.post(postContent+'upload-plan',planRequest('X',X,course.head.snapshotId,'x-reuse'));
 assert.equal(allUpload.transfer,null);assert.deepEqual(allUpload.reused,[common.file]);
 assert.equal((await publish(f,allUpload,null,3)).head.snapshotId,course.head.snapshotId);
 const wrong=structuredClone(Aac);wrong.meta.files[0].mime='audio/mpeg';
 assert.equal((await f.post(postContent+'upload-plan',planRequest('bad-mime',wrong,course.head.snapshotId),undefined,422)).error,'V2_MIME_MISMATCH');
 const paac=await f.post(postContent+'upload-plan',planRequest('AAC',Aac,course.head.snapshotId));
 const publishedAac=await publish(f,paac,await f.packet(paac,Aac.content),3);
 const aacPlan=await f.post(postContent+'download-plan',{scope,requestId:'aac-install',snapshotId:publishedAac.head.snapshotId,
  pin:publishedAac.pin,present:[]},f.client);
 const aacReceipt=await f.packet(aacPlan,cache,f.client);
 assert.deepEqual(cache[aac.file.sha256],aac.raw);
 await f.repo.revoke(f.client.sid);
 assert.equal((await f.post(postContent+'install',installRequest(aacPlan,aacReceipt),f.client,403)).error,'SESSION_REVOKED');
 // The backup registry must not require diagnostic version metadata.
 await f.pool.query('UPDATE p22_stage26.v2_blobs SET storage_version=NULL');
 const state=await capturePostgres(f.repo,async()=>{});
 assert.ok(state.migrations.some(x=>x.id==='007'));
 assert.equal(state.tables.v2_meta.length,3);assert.equal(state.tables.v2_blob_refs.length,4);
 const dir=await mkdtemp(join(tmpdir(),'c5-backup-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 await mkdir(join(dir,'journal'),{mode:0o700});
 const encrypted=new Map();let sequence=0;
 const backup=new BackupService({repository:f.repo,mediaStore:f.drive.store,clock:()=>f.clock()*1000,
  ledger:new BackupLedger(join(dir,'journal'),randomBytes(32)),key:randomBytes(32),
  storage:{privateVerified:true,capacity:async()=>1000000000n,reserve:async()=>`backup-${++sequence}`,
   put:async(bytes,{objectId:id,sha256})=>{encrypted.set(id,bytes);return {id,bytes:bytes.length,sha256};},
   read:async({id})=>encrypted.get(id)}});
 const beforeBackup=f.drive.counts.reads.length;
 const backupReceipt=await backup.handle(f.actor,'create',{requestId:'v2-backup'});
 assert.equal(backupReceipt.status,'PASS');
 assert.equal(f.drive.counts.reads.length-beforeBackup,3);
 const checked=await backup.handle(f.actor,'restore-test',{backupId:backupReceipt.backupId,requestId:'v2-restore'});
 assert.equal(checked.restore.mediaVerified,3);assert.equal(checked.restore.rows.v2_blob_refs,4);
 assert.equal(checked.restore.activeSessions,0);
 const summary=await backup.adminSummary(f.actor);
 assert.equal(summary.lastBackup.backupId,backupReceipt.backupId);
 assert.equal(summary.integrity.backupId,backupReceipt.backupId);
 assert.equal(summary.lastRestoreTest.status,'PASS');
 assert.equal(summary.lastRestoreTest.lastPass.backupId,backupReceipt.backupId);
 assert.equal(summary.lastRealRecovery,null);

 const restored=new PGlite();t.after(()=>restored.close());
 const result=await restorePostgres(state,{query:async(sql,args)=>args===undefined?(await restored.exec(sql)).at(-1):restored.query(sql,args),exec:sql=>restored.exec(sql)});
 assert.equal(result.rows.v2_blob_refs,4);assert.equal(result.activeSessions,0);
 assert.equal((await restored.query('SELECT count(*)::int AS active FROM p22_stage26.v2_plans WHERE NOT cancelled')).rows[0].active,0);
 assert.equal((await restored.query("SELECT payload_item->'course'->'programs'->0->'pin' as pin FROM p22_stage26.snapshots s, LATERAL jsonb_array_elements(s.payload->'items') i(payload_item) WHERE payload_item->>'contentId'='course' LIMIT 1")).rows[0].pin.sha256,px.pin.sha256);
});

function legacyZip(fixture,contentId) {
 const {manifest,files}=fixture.meta;
 const zip=syntheticZip([{name:'manifest.json',data:Buffer.from(JSON.stringify(manifest))},
  ...files.map(({sha256})=>({name:'blobs/'+sha256,data:fixture.content[sha256]}))]);
 const d=descriptor(zip,'application/zip');
 const {payload}=inspectMeta(scope,contentId,fixture.meta);
 const item={contentId,revisionId:d.sha256,...d,title:'Архив',dependencies:[],capsuleRoots:payload.roots};
 return {zip,item};
}

test('durable archive jobs recover a lost worker and gate legacy catalog and course publication',async t=>{
 let failPhase=false;
 const f=await setup(t,{inject:async phase=>{if (failPhase && phase==='afterCommit') {failPhase=false;throw Error('interrupted response');}}});
 const {zip,item}=legacyZip(X,'legacy-x');
 const files=[Object.fromEntries(['contentId','revisionId','byteLength','mime','sha256'].map(key=>[key,item[key]]))];
 const manifest={schemaVersion:1,files},manifestHash=digest(manifest),operationId='legacy-upload';
 await f.post(transfer+'admit',{operationId,direction:'upload',manifestHash,manifest});
 await f.packet({transfer:{operationId,direction:'upload',manifestHash,manifest}},{[item.sha256]:zip});
 const snapshot={...f.snapshot(),items:[item]};
 assert.equal((await f.post('/catalog/publish-committed',{requestId:'blocked',snapshot,expectedRevision:0},undefined,409)).error,'CAPSULE_PROOF_REQUIRED');
 const submit={scope,operationId,item,requestId:'proof-x'};
 assert.equal((await f.post(postProof+'submit',submit)).state,'pending');
 assert.equal((await f.post(postProof+'status',{requestId:submit.requestId},f.client,403)).error,'PUBLISH_DENIED');
 failPhase=true;
 assert.equal((await f.post(postProof+'run',{requestId:submit.requestId},undefined,503)).error,'STAGING_UNAVAILABLE');
 assert.equal((await f.post(postProof+'status',{requestId:submit.requestId})).state,'running');
 f.advance(181);
 const interrupted=await f.post(postProof+'status',{requestId:submit.requestId});
 assert.equal(interrupted.state,'retry');assert.equal(interrupted.error,'CAPSULE_JOB_INTERRUPTED');
 f.drive.state.failArchiveReads=true;
 const retry=await f.post(postProof+'run',{requestId:submit.requestId});
 assert.equal(retry.state,'retry');assert.equal(retry.error,'DRIVE_RETRY_REQUIRED');
 f.drive.state.failArchiveReads=false;
 const verified=await f.post(postProof+'run',{requestId:submit.requestId});
 assert.equal(verified.state,'verified');assert.equal(verified.attempts,3);
 assert.deepEqual(verified.proof.roots,item.capsuleRoots);
 assert.equal(verified.proof.transferReceiptId.startsWith('package-media:'),true);
 assert.equal(f.drive.counts.archiveReads,2);
 assert.deepEqual(await f.post(postProof+'run',{requestId:submit.requestId}),verified);
 assert.equal(f.drive.counts.archiveReads,2);
 const object=[...f.drive.objects.values()][0];
 object.version='2';
 const originalBytes=object.bytes;
 object.bytes=Buffer.alloc(originalBytes.length,7);
 assert.equal((await f.post('/catalog/publish-committed',{requestId:'stale-proof',snapshot,expectedRevision:0},undefined,422)).error,'DRIVE_CHECKSUM_MISMATCH');
 object.bytes=originalBytes;
 const wrong=structuredClone(submit);wrong.requestId='wrong-root';wrong.item.capsuleRoots[0].digest=wrong.item.capsuleRoots[0].revision='b'.repeat(64);
 await f.post(postProof+'submit',wrong);
 assert.equal((await f.post(postProof+'run',{requestId:wrong.requestId})).error,'CAPSULE_ROOTS_MISMATCH');
 // A counter-only change does not require another archive proof.
 const head=await f.post('/catalog/publish-committed',{requestId:'ready',snapshot,expectedRevision:0});
 assert.equal(head.catalogRevision,1);
 const course={scope,courseId:'legacy-course',requestId:'course-pub',expectedCatalogRevision:1,
  expectedCourseRevisionId:null,definition:{title:'Курс',annotation:'',description:'',programs:[
   {stepId:'x',programId:item.capsuleRoots[0].logicalId,programRevisionId:item.capsuleRoots[0].revision,
    catalogItemId:item.contentId,zipSha256:item.sha256}]}};
 object.version='3';
 object.bytes=Buffer.alloc(originalBytes.length,8);
 assert.equal((await f.post('/course/publish',course,undefined,422)).error,'DRIVE_CHECKSUM_MISMATCH');
 object.bytes=originalBytes;
 const before=f.drive.counts.archiveReads;
 const next={...snapshot,catalogRevision:2,items:[{...item,title:'Новая подпись'}]};
 const unchanged=await f.post('/catalog/publish-committed',{requestId:'old-access',snapshot:next,expectedRevision:1});
 assert.equal(f.drive.counts.archiveReads,before);
 const backfill={...submit,requestId:'legacy-backfill',operationId:null};
 await f.post(postProof+'submit',backfill);
 const priorZip=await f.post(postProof+'run',{requestId:backfill.requestId});
 assert.equal(priorZip.state,'verified');assert.equal(priorZip.proof.transferReceiptId,null);
 assert.equal(f.drive.counts.archiveReads,before+1);
 object.version=undefined;
 const legacyCourse=await f.post('/course/publish',{...course,expectedCatalogRevision:unchanged.catalogRevision});
 assert.equal(legacyCourse.head.catalogRevision,3);
});

test('expired lease recovers already committed bytes and fences the original admission',async t=>{
 const f=await setup(t);
 const upload=await f.post(postContent+'upload-plan',planRequest('X',X));
 const {operationId,manifestHash,manifest}=upload.transfer,{contentId,revisionId,sha256}=manifest.files[0];
 const file={operationId,manifestHash,contentId,revisionId};
 await f.post(transfer+'open-upload',file);
 await f.post(transfer+'upload-chunk',{...file,offset:0,bytes:X.content[sha256].toString('base64')});
 // The client lost its response before commit-upload and finish-package, then the original lease expired.
 f.advance(901);
 await f.refresh();
 const retry=await f.post(postContent+'upload-plan',planRequest('X',X,null,'after-expiry'));
 assert.equal(retry.transfer,null);
 assert.equal((await f.post(transfer+'commit-upload',file,undefined,409)).error,'PACKAGE_NOT_ACTIVE');
 const receipt=await publish(f,retry,null,0);
 const writeCount=f.drive.counts.writes.length;
 const oldPin=receipt.pin;
 const [id]=f.drive.objects.keys();
 f.drive.objects.delete(id); // synthetic provider loss only
 const repair=await f.post(postContent+'upload-plan',planRequest('X',X,receipt.head.snapshotId,'repair'));
 assert.deepEqual(repair.missing,[media[0].file]);
 const repaired=await publish(f,repair,await f.packet(repair,X.content),1);
 assert.deepEqual(repaired.pin,oldPin);assert.equal(repaired.head.snapshotId,receipt.head.snapshotId);
 assert.equal(f.drive.counts.writes.length,writeCount+1);
});

test('META exact track/module/template roots match verified ZIP, and unchanged catalogs have no global ZIP scan',async()=>{
 for (const [type,base] of [['track',media[0]],['module',media[1]],['template',media[0]]]) {
  const fixture=type==='module'?metaFixture('Модуль',1,[media[0],base]):metaFixture('Проверка',0,[base]);
  const {manifest}=fixture.meta;
  if (type!=='template') manifest.records.session_templates=[];
  if (type==='track') {manifest.records.module_definitions=[];manifest.dependencies=[];}
  manifest.scope=type;
  delete manifest.id;manifest.id=digest(manifest);
  const {zip,item}=legacyZip(fixture,'id-'+type);
  const result=await inspectCapsuleStream(Readable.from([zip]),item);
  assert.deepEqual(result.roots,item.capsuleRoots);
  assert.equal(result.roots[0].type,type);
  assert.equal(result.closureHash,inspectMeta(scope,'id-'+type,fixture.meta).pin.closureHash);
 }
 let read=0;
 const session={sid:'test',expiresAt:80,roleVersion:1,installationGeneration:0,revoked:false};
 const processor=new CapsuleJobs({clock:()=>0,session:async()=>session},()=>{read++;throw Error('must not fetch');});
 const {item}=legacyZip(X,'example');
 const items=Array.from({length:80},(_,i)=>({...item,contentId:'archive-'+i}));
 const db={query(){throw Error('must not query proof for an unchanged archive');}};
 await processor.assertCatalogChange(db,{scope,items:items.map(x=>({...x,title:'Changed metadata'}))},new Map(items.map(x=>[x.contentId,x])),session);
 assert.equal(read,0);
});

test('C7 ratings and statistics use actual V2 publication, transfer and installation receipts',async t=>{
 const f=await setup(t,{adminV1:true}),common=media[0].file;
 const p=await f.post(postContent+'upload-plan',planRequest('X',X));
 const pub=await publish(f,p,await f.packet(p,X.content),0);
 const programId=p.meta.roots[0].logicalId;
 const pin={programId,contentId:pub.pin.contentId,revisionId:pub.pin.revisionId};
 const target={...pin,ratingEpochId:'initial'};
 const plan=(id,pin,snapshotId,present,actor)=>f.post(postContent+'download-plan',{scope,requestId:id,snapshotId,pin,present},actor);
 const ratings=(path,body,actor,status)=>f.post('/ratings/v1/'+path,body,actor,status);
 const answer=(id,overall,completedAt=f.clock()*1000,tgt=target)=>({eventId:id,target:tgt,completedAt,
  outcome:'COMPLETED',answers:{immersion:null,comfort:3,result:null,overall}});
 const stats=()=>f.post('/admin/statistics',{from:null,to:null});
 const binary=await plan('first-install',pub.pin,pub.head.snapshotId,[],f.client);
 const exactFile=binary.transfer.manifest.files[0];
 const ref={operationId:binary.operationId,manifestHash:binary.transfer.manifestHash,
  contentId:exactFile.contentId,revisionId:exactFile.revisionId};
 const locator=[...f.drive.objects.keys()][0];
 const original=f.drive.objects.get(locator);
 f.drive.objects.delete(locator);
 for(let i=0;i<2;i++) assert.equal((await f.post(transfer+'read-chunk',{...ref,offset:0,length:common.byteLength},f.client,404)).error,
  'DRIVE_FILE_NOT_FOUND');
 assert.equal((await stats()).activeTransferErrors,1);
 f.drive.objects.set(locator,original);
 const transferReceipt=await f.packet(binary,{},f.client);
 assert.equal((await stats()).activeTransferErrors,0);
 assert.equal((await stats()).downloads,1);
 assert.equal((await stats()).confirmedProgramInstalls,0);
 assert.equal((await ratings('ingest',answer('before-install',4),f.client,409)).error,'RATING_INSTALL_EVIDENCE_REQUIRED');
 const install=await f.post(postContent+'install',installRequest(binary,transferReceipt),f.client);
 assert.equal((await f.post(postContent+'install',installRequest(binary,transferReceipt),f.client)).receiptId,install.receiptId);
 assert.equal((await ratings('read',pin,f.client)).rating.state,'NO_RATINGS');
 assert.equal((await ratings('ingest',answer('author-self-test',5),f.actor,403)).error,'RATING_NOT_INDEPENDENT');
 assert.equal((await ratings('ingest',{...answer('bad',5),outcome:'INTERRUPTED'},f.client,422)).error,'RATING_EVENT_INVALID');
 const first=await ratings('ingest',answer('first',2),f.client);
 assert.deepEqual(await ratings('ingest',answer('first',2),f.client),first);
 const sparse=await ratings('read',pin,f.client);
 assert.equal(sparse.rating.state,'INSUFFICIENT');
 assert.equal(sparse.rating.count,undefined);
 assert.equal(sparse.rating.scoreSum,undefined);
 for(let i=1;i<=4;i++) {
  const who=f.claims(await f.repo.restore(f.proof('synthetic-rating-'+i),'reader-'+i,'login-'+i,{allowNew:true}));
  const all=await plan('install-'+i,pub.pin,pub.head.snapshotId,[common],who);
  assert.equal(all.transfer,null);
  await f.post(postContent+'install',installRequest(all,null),who);
  await ratings('ingest',answer('vote-'+i,3+i%2),who);
  if(i<4) assert.deepEqual(await ratings('read',pin,who),sparse);
 }
 const rated=await ratings('read',pin,f.client);
 assert.equal(rated.rating.state,'VISIBLE');
 assert.equal(rated.rating.count,5);
 assert.equal(rated.rating.scoreSum,16);
 assert.equal(rated.ratingHash,digest(rated.rating));
 f.advance(1);
 const later={...answer('later',null),answers:{immersion:5,comfort:null,result:4,overall:null}};
 await ratings('ingest',later,f.client);
 await ratings('ingest',answer('older',1,f.clock()*1000-2000),f.client);
 assert.deepEqual(await ratings('read',pin,f.client),rated);
 const detail=await f.post('/admin/ratings-detail',{programId,ratingEpochId:'initial'});
 assert.equal(detail.scales.immersion.count,1);
 assert.equal(detail.scales.overall.count,5);
 assert.equal(detail.scales.overall.average,3.2);
 assert.equal(detail.releases[0].revisionId,pin.revisionId);

 const alt=await f.post(postContent+'upload-plan',planRequest('X-alias',X,pub.head.snapshotId));
 const changed=await publish(f,alt,null,1);
 const secondDevice=f.claims(await f.repo.restore(f.proof('synthetic-client'),'client-new-device','login2',{allowNew:true}));
 const again=await plan('same-program',changed.pin,changed.head.snapshotId,[common],secondDevice);
 await f.post(postContent+'install',installRequest(again,null),secondDevice);
 const totals=await stats();
 assert.deepEqual([totals.uploads,totals.downloads,totals.confirmedProgramInstalls,totals.receivedRatings],[1,1,5,7]);
 assert.equal((await f.post('/admin/catalog-detail',{})).published.programs,1);
 const checked=await f.post('/admin/catalog-integrity',{requestId:'v2-integrity',expectedSnapshotId:changed.head.snapshotId});
 assert.equal(checked.status,'PASS');assert.equal(checked.checkedMediaBindings,2);
 const advance={requestId:'major-change',target};
 const epoch=await ratings('epoch',advance,f.actor);
 assert.deepEqual(await ratings('epoch',advance,f.actor),epoch);
 const republish=await f.post(postContent+'upload-plan',planRequest('X-alias',X,changed.head.snapshotId,'old-alias-republish'));
 assert.equal((await publish(f,republish,null,2)).head.snapshotId,changed.head.snapshotId);
 assert.equal((await ratings('read',{programId,contentId:'X-alias',revisionId:changed.pin.revisionId},f.client)).rating.ratingEpochId,'initial');
 const fresh=await ratings('read',pin,f.client);
 assert.equal(fresh.rating.ratingEpochId,epoch.ratingEpochId);
 assert.equal(fresh.rating.state,'NO_RATINGS');
 assert.ok(fresh.rating.ratingRevision>rated.rating.ratingRevision);
 await ratings('ingest',answer('late-old-epoch',5),secondDevice);
 assert.equal((await ratings('read',pin,f.client)).rating.state,'NO_RATINGS');
 assert.equal((await f.post('/admin/ratings-detail',{programId,ratingEpochId:'initial'})).scales.overall.count,5);
 await ratings('ingest',answer('new-epoch',4,f.clock()*1000,{...target,ratingEpochId:epoch.ratingEpochId}),f.client);
 assert.equal((await ratings('read',pin,f.client)).rating.state,'INSUFFICIENT');
 const sameHead=await f.post('/catalog/sql-head',{scope},f.client);
 assert.equal(sameHead.head.snapshotId,changed.head.snapshotId);
 const archive=await capturePostgres(f.repo,async()=>{});
 assert.equal(archive.tables.admin_rating_events.length,9);
 assert.equal(archive.tables.admin_program_installs.length,5);
 const isolated=new PGlite();t.after(()=>isolated.close());
 const restored=await restorePostgres(archive,isolated);
 assert.equal(restored.rows.admin_rating_events,9);
 assert.equal(restored.rows.admin_rating_votes,14);
 assert.equal(restored.activeSessions,0);
});
