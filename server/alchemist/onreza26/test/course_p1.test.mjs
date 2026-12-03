import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import test from 'node:test';
import {CourseApi} from '../adapters/course.mjs';
import {PackageAdmission} from '../adapters/package_admission.mjs';
import {PackageMedia} from '../adapters/package_media.mjs';
import {handler} from '../compute.mjs';
import {digest} from '../core/contracts.mjs';
import {sign} from '../core/security.mjs';
import {fixture} from './support.mjs';

const scope='client:public';
const hash=value=>createHash('sha256').update(value).digest('hex');
const ref=({contentId,revisionId,sha256})=>({contentId,revisionId,sha256});

test('course META X/Y keeps ordered exact references and reuses a committed program across courses',async t=>{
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
 const account='synthetic-course-reader';
 const login=async(iid,request)=>f.claims(await f.repo.restore(f.proof(account),iid,request,{allowNew:true}));
 let reader=await login('reader-one','login-one');
 const secondDevice=await login('reader-two','login-two');
 const gate=new PackageAdmission(f.repo,{requireCommittedMedia:true});
 const blobs=new Map(),reads=[];
 const items=await Promise.all('ABCD'.split('').map(async id=>{
  const bytes=Buffer.from('synthetic program '+id);
  const sha256=hash(bytes),programRevision=hash('program revision '+id);
  const card={contentId:'card-'+id,revisionId:sha256,sha256,mime:'application/zip',
   byteLength:bytes.length,title:id,dependencies:[],
   capsuleRoots:[{type:'template',logicalId:'program-'+id,revision:programRevision,digest:programRevision}]};
  const driveId='opaque-'+id;
  blobs.set(driveId,bytes);
  await f.pool.query('INSERT INTO p22_stage26.published_media VALUES ($1,$2,$3,$4,$5,$6)',
   [card.contentId,card.revisionId,card.sha256,card.byteLength,card.mime,driveId]);
  return card;
 }));
 const byId=new Map(items.map(item=>[item.title,item]));
 const step=id=>{
  const item=byId.get(id);
  return {stepId:'step-'+id,programId:item.capsuleRoots[0].logicalId,
   programRevisionId:item.capsuleRoots[0].revision,catalogItemId:item.contentId,zipSha256:item.sha256};
 };
 const definition=(title,order)=>({title,annotation:'Synthetic',description:'P1 fixture',
  programs:[...order].map(step)});
 const start=await f.repo.publish(owner,{requestId:'base',snapshot:{...f.snapshot(),items},expectedRevision:0},{committedMedia:true});
 const media=new PackageMedia(gate,async()=>({
  async readRange(id,file,offset,length) {
   const bytes=blobs.get(id);
   reads.push(id);
   assert.equal(file.sha256,hash(bytes));
   return bytes.subarray(offset,offset+length);
  },
 }),f.key);
 const api=new CourseApi(f.repo,gate);
 const server=createServer(handler({env:{P22_SERVICE_MODE:'NORMAL'},repository:f.repo,packageGate:gate,packageMedia:media,
  courses:api,enabled:true,clock:f.clock,sessionKey:f.key}));
 server.listen(0,'127.0.0.1');
 t.after(()=>server.close());
 await once(server,'listening');
 const post=async(path,body,claims=reader)=>{
  const response=await fetch('http://127.0.0.1:'+server.address().port+'/_staging/'+path,{
   method:'POST',headers:{Authorization:'Bearer '+sign(claims,f.key)},body:JSON.stringify(body),
  });
  return [response.status,await response.json()];
 };
 const ok=async(...args)=>{
  const [status,data]=await post(...args);
  assert.equal(status,200,JSON.stringify(data));
  return data;
 };
 const reject=async(code,status,...args)=>assert.deepEqual(await post(...args),[status,{error:code}]);
 const x={scope,courseId:'course-X',requestId:'publish-X',expectedCatalogRevision:start.catalogRevision,
  expectedCourseRevisionId:null,definition:definition('Course X','ABC')};
 const y0={...x,courseId:'course-Y',requestId:'publish-Y',definition:definition('Course Y','AD')};
 await reject('PUBLISH_DENIED',403,'course/publish',x);
 await reject('SCOPE_DENIED',403,'course/publish',{...x,scope:'client:private'},owner);
 await reject('COURSE_PROGRAM_NOT_CURRENT',409,'course/publish',{
  ...x,definition:{...x.definition,programs:[{...step('A'),programRevisionId:'c'.repeat(64)}]},
 },owner);
 const publishedX=await ok('course/publish',x,owner);
 assert.deepEqual(await ok('course/publish',x,owner),publishedX);
 await reject('IDEMPOTENCY_CONFLICT',409,'course/publish',{...x,definition:definition('Changed','ABC')},owner);
 await reject('REVISION_CONFLICT',409,'course/publish',y0,owner);
 const y={...y0,expectedCatalogRevision:publishedX.head.catalogRevision};
 failPhase='afterCommit';
 await reject('STAGING_UNAVAILABLE',503,'course/publish',y,owner);
 const publishedY=await ok('course/publish',y,owner);
 assert.equal(publishedY.head.catalogRevision,3);
 const current=await ok('course/get',{scope,courseId:x.courseId});
 assert.equal(current.head.snapshotId,publishedY.head.snapshotId);
 assert.equal(current.entry.mime,undefined);
 assert.equal(current.entry.byteLength,undefined);
 assert.equal(current.entry.sha256,digest({courseId:x.courseId,course:current.entry.course}));
 assert.deepEqual(current.entry.dependencies,[ref(byId.get('A')),ref(byId.get('B')),ref(byId.get('C'))]);
 const readY=await ok('course/get',{scope,courseId:y.courseId});
 assert.deepEqual(readY.entry.course.programs.map(item=>item.stepId),['step-A','step-D']);
 assert.equal(readY.nextInstallationStepId,'step-A');
 const request=(course,id)=>({
  scope,courseId:course.courseId,courseRevisionId:course.courseRevisionId,
  snapshotId:current.head.snapshotId,stepId:'step-'+id,reuseInstalled:true,
 });
 await reject('COURSE_PREVIOUS_INSTALL_REQUIRED',409,'course/admit',request(publishedX,'B'));
 const a=await ok('course/admit',request(publishedX,'A'));
 assert.equal(a.admission.state,'admitted');
 assert.equal(a.command.manifest.files.length,1);
 const sameA=await ok('course/admit',request(publishedY,'A'));
 assert.deepEqual(sameA,a);
 const {operationId,manifestHash}=a.command;
 const aBytes=blobs.get('opaque-A');
 const confirm={scope,courseId:x.courseId,courseRevisionId:publishedX.courseRevisionId,stepId:'step-A',
  requestId:'install-A',operationId,manifestHash,
  transferReceiptId:'package-media:'+digest([reader.sub,reader.iid,operationId]),
  localCommit:{programId:step('A').programId,programRevisionId:step('A').programRevisionId,zipSha256:hash(aBytes)}};
 await reject('COURSE_DOWNLOAD_RECEIPT_REQUIRED',409,'course/install',confirm);
 await reject('COURSE_STEP_ADMISSION_REQUIRED',409,'transfer/admit',a.command,secondDevice);
 const wholeCourse={schemaVersion:1,root:ref(current.entry),files:a.command.manifest.files};
 await reject('COURSE_STEP_ADMISSION_REQUIRED',409,'transfer/admit',
  {...a.command,operationId:'whole-course',manifest:wholeCourse,manifestHash:digest(wholeCourse)});
 const range=await ok('transfer/read-chunk',{operationId,manifestHash,contentId:'card-A',
  revisionId:hash(aBytes),length:aBytes.length,offset:0});
 assert.deepEqual(Buffer.from(range.bytes,'base64'),aBytes);
 const closed=await ok('transfer/finish-package',{operationId,manifestHash});
 assert.equal(closed.receiptId,confirm.transferReceiptId);
 await reject('COURSE_DOWNLOAD_RECEIPT_REQUIRED',409,'course/install',confirm,secondDevice);
 await reject('COURSE_INSTALL_EVIDENCE_MISMATCH',409,'course/install',{
  ...confirm,localCommit:{...confirm.localCommit,zipSha256:hash('wrong')},
 });
 // A finished delivery remains usable as evidence after its byte lease expires.
 f.advance(901);
 reader=await login('reader-one','login-after-expiry');
 failPhase='afterCommit';
 await reject('STAGING_UNAVAILABLE',503,'course/install',confirm);
 const installed=await ok('course/install',confirm);
 assert.equal(installed.localEvidence,'client-reported-commit');
 assert.equal(installed.status,'CONFIRMED');
 const stored=(await f.pool.query('SELECT payload FROM p22_stage26.receipts WHERE key=$1',[installed.receiptId])).rows[0].payload;
 assert.deepEqual(stored,{accountUid:reader.sub,receipt:installed});
 assert.equal(installed.accountUid,undefined);
 assert.deepEqual(await ok('course/admit',request(publishedY,'A')),{state:'installed',receipt:installed});
 assert.equal((await ok('course/get',{scope,courseId:y.courseId})).nextInstallationStepId,'step-D');
 assert.equal((await ok('course/admit',request(publishedX,'B'))).state,'transfer');
 assert.equal((await ok('course/admit',request(publishedY,'D'))).state,'transfer');
 await reject('COURSE_PREVIOUS_INSTALL_REQUIRED',409,'course/admit',request(publishedX,'C'));
 assert.deepEqual(reads,['opaque-A']);
 // The old download lease, install receipt and local work name all survived
 // the loss. Force a fresh operation with the same wire and exact manifest.
 const restoreA={...request(publishedX,'A'),reuseInstalled:false};
 const retry=await ok('course/admit',restoreA);
 assert.equal(retry.state,'transfer');
 assert.equal(retry.admission.state,'admitted');
 assert.notEqual(retry.command.operationId,operationId);
 assert.deepEqual(retry.command.manifest,a.command.manifest);
 assert.deepEqual(await ok('course/admit',restoreA),retry);
 assert.deepEqual(await ok('course/admit',{...request(publishedY,'A'),reuseInstalled:false}),retry);
 await reject('COURSE_STEP_ADMISSION_REQUIRED',409,'transfer/admit',retry.command,
  await login('reader-three','login-three'));
 await reject('PACKAGE_TRANSFER_INCOMPLETE',409,'transfer/finish-package',{
  operationId:retry.command.operationId,manifestHash,
 });
 const retryRange=await ok('transfer/read-chunk',{operationId:retry.command.operationId,manifestHash,
  contentId:'card-A',revisionId:hash(aBytes),length:aBytes.length,offset:0});
 assert.deepEqual(Buffer.from(retryRange.bytes,'base64'),aBytes);
 const closedAgain=await ok('transfer/finish-package',{operationId:retry.command.operationId,manifestHash});
 assert.notEqual(closedAgain.receiptId,closed.receiptId);
 const confirmedAgain={...confirm,requestId:'restore-A',operationId:retry.command.operationId,
  transferReceiptId:closedAgain.receiptId};
 failPhase='afterCommit';
 await reject('STAGING_UNAVAILABLE',503,'course/install',confirmedAgain);
 assert.deepEqual(await ok('course/install',confirmedAgain),installed);
 assert.deepEqual(await ok('course/install',confirmedAgain),installed);
 assert.deepEqual(await ok('course/install',confirm),installed);
 await reject('COURSE_DOWNLOAD_RECEIPT_REQUIRED',409,'course/install',{...confirm,requestId:'stale-repair'});
 const another=await ok('course/admit',restoreA);
 assert.notEqual(another.command.operationId,retry.command.operationId);
 assert.deepEqual(await ok('course/admit',restoreA),another);
 assert.deepEqual(await ok('course/admit',request(publishedY,'A')),{state:'installed',receipt:installed});
 assert.deepEqual(reads,['opaque-A','opaque-A']);
 assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM p22_stage26.receipts WHERE key LIKE 'course-installed:%'")).rows[0].n,1);
 assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM p22_stage26.published_media')).rows[0].n,4);

 const freshOwner=f.claims(await f.repo.restore(f.proof(),f.session.iid,'new-owner',{allowNew:true}));
 const revision2=await ok('course/publish',{
  ...x,requestId:'extend-X',expectedCourseRevisionId:publishedX.courseRevisionId,
  expectedCatalogRevision:3,definition:definition('Course X','ABCD'),
 },freshOwner);
 assert.notEqual(revision2.courseRevisionId,publishedX.courseRevisionId);
 await reject('COURSE_REVISION_CHANGED',409,'course/install',confirm);
 assert.equal((await ok('course/get',{scope,courseId:x.courseId})).nextInstallationStepId,'step-B');
 assert.deepEqual((await ok('course/get',{scope,courseId:y.courseId})).entry.course,readY.entry.course);
 const {snapshot}=await ok('catalog/snapshot',{scope,snapshotId:revision2.head.snapshotId});
 const changed=snapshot.items.map(item=>item.contentId===x.courseId ? {...item,title:'Forged'} : item);
 await reject('COURSE_PUBLICATION_REQUIRED',409,'catalog/publish-committed',{
  requestId:'overwrite-typed-course',expectedRevision:4,snapshot:{...snapshot,catalogRevision:5,items:changed},
 },freshOwner);
 const withdrawal=snapshot.items.filter(item=>item.contentId!==x.courseId);
 await ok('catalog/publish-committed',{
  requestId:'withdraw-X',expectedRevision:4,snapshot:{...snapshot,catalogRevision:5,items:withdrawal},
 },freshOwner);
 await reject('COURSE_NOT_AVAILABLE',404,'course/get',{scope,courseId:x.courseId});
 const beforeEdit=await ok('course/get',{scope,courseId:y.courseId});
 const batch={scope,expectedCatalogRevision:beforeEdit.head.catalogRevision,
  targets:[beforeEdit.entry,byId.get('A')].map(item=>({
   contentId:item.contentId,revisionId:item.revisionId,expectedMetadataRevisionId:null,
   metadata:{authorDisplayName:'Автор',categoryIds:['training'],tags:['focus'],language:'ru'},
  })),
 };
 const {previewId}=await ok('catalog/metadata-batch-preview',batch,freshOwner);
 const batchReceipt=await ok('catalog/metadata-batch-apply',{
  ...batch,previewId,requestId:'course-and-program-meta',
 },freshOwner);
 const edited=await ok('course/get',{scope,courseId:y.courseId});
 assert.equal(edited.head.snapshotId,batchReceipt.head.snapshotId);
 assert.equal(edited.entry.revisionId,beforeEdit.entry.revisionId);
 assert.equal(edited.entry.sha256,beforeEdit.entry.sha256);
 assert.deepEqual(edited.entry.course,beforeEdit.entry.course);
 assert.deepEqual(edited.entry.dependencies,beforeEdit.entry.dependencies);
 assert.deepEqual(edited.installations,beforeEdit.installations);
 const revisedY=await ok('course/publish',{
  ...y,requestId:'revise-Y',expectedCatalogRevision:edited.head.catalogRevision,
  expectedCourseRevisionId:edited.entry.revisionId,definition:definition('Updated Y','AD'),
 },freshOwner);
 const newY=await ok('course/get',{scope,courseId:y.courseId});
 assert.equal(newY.entry.revisionId,revisedY.courseRevisionId);
 assert.equal(newY.entry.authorDisplayName,edited.entry.authorDisplayName);
 assert.notEqual(newY.entry.metadataRevisionId,edited.entry.metadataRevisionId);
 await f.repo.revoke(reader.sid);
 await reject('SESSION_REVOKED',403,'course/get',{scope,courseId:y.courseId});
});
