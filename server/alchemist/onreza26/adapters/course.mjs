import {digest} from '../core/contracts.mjs';
import {courseEntry,courseRequest,courseProgramManifest,publicationRoles} from '../core/course.mjs';
import {metadataProjection,metadataRevision,assertEditorialRefs} from '../core/catalog_metadata.mjs';
import {packageMediaReceiptKey} from '../core/package_manifest.mjs';
import {checkSession,fail} from '../core/security.mjs';
import {recordProgramInstall} from './admin_facts.mjs';

const authorityKey=actor=>actor.durableR1?[actor.uid,actor.iid,actor.installationGeneration]:[actor.uid,actor.iid,actor.roleVersion,actor.installationGeneration];
const programKey=step=>({
 programId:step.programId,programRevisionId:step.programRevisionId,
 catalogItemId:step.catalogItemId,zipSha256:step.zipSha256,
});
const installationKey=(actor,step)=>'course-installed:'+digest([authorityKey(actor),programKey(step)]);
const operationId=(snapshotId,manifestHash,previousTransfer)=>
 'p22-course-'+digest(previousTransfer ? [snapshotId,manifestHash,previousTransfer] : [snapshotId,manifestHash]);
const lastTransfer=installed=>installed?.lastTransferReceiptId??installed?.receipt.transferReceiptId;
async function readReceipt(db,key) {
 return (await db.query('SELECT fingerprint,payload FROM p22_stage26.receipts WHERE key=$1',[key])).rows[0];
}
function replay(prior,fingerprint) {
 if (prior.fingerprint!==fingerprint) fail('IDEMPOTENCY_CONFLICT',409);
 return prior.payload;
}
const insertReceipt=(db,key,fingerprint,payload)=>db.query(
 'INSERT INTO p22_stage26.receipts VALUES($1,$2,$3)',[key,fingerprint,payload]);

export class CourseApi {
 constructor(repository,admission,{capsuleJobs=null,contentV2=null}={}) {
  Object.assign(this,{repository,admission,capsuleJobs,contentV2});
 }

 async #authority(db,claims,{lock=false}={}) {
  const actor=await (lock?this.repository.lockedSession(claims.sid,db):this.repository.session(claims.sid,db));
  checkSession(actor,claims,this.repository.clock());
  return actor;
 }

 async #current(db,scope,{lock=false}={}) {
  const row=(await db.query('SELECT version,payload FROM p22_stage26.heads WHERE scope=$1'+
   (lock?' FOR UPDATE':''),[scope])).rows[0];
  if (!row) fail('COURSE_CATALOG_UNAVAILABLE',404);
  const head=row.payload;
  if (head.scope!==scope || head.catalogRevision!==Number(row.version)) fail('HEAD_INTEGRITY_FAILURE');
  return {head,snapshot:await this.repository.catalogSnapshot(db,head)};
 }

 #course(snapshot,courseId,revision) {
  const entry=snapshot.items.find(item=>item.contentId===courseId && item.course);
  if (!entry) fail('COURSE_NOT_AVAILABLE',404);
  if (revision!==undefined && entry.revisionId!==revision) fail('COURSE_REVISION_CHANGED',409);
  return entry;
 }

 async #installed(db,actor,entry) {
  const keys=entry.course.programs.map(step=>installationKey(actor,step));
  const rows=(await db.query('SELECT key,payload FROM p22_stage26.receipts WHERE key=ANY($1::text[])',[keys])).rows;
  const found=new Map(rows.map(({key,payload})=>[key,payload]));
  return keys.map(key=>found.get(key)??null);
 }

 #step(entry,installed,stepId) {
  const index=entry.course.programs.findIndex(step=>step.stepId===stepId);
  if (index<0) fail('COURSE_STEP_NOT_FOUND',404);
  if (installed.slice(0,index).some(receipt=>receipt===null)) fail('COURSE_PREVIOUS_INSTALL_REQUIRED',409);
  return index;
 }

 async handle(claims,action,body) {
  const v2=action==='publish-v2';
  const q=courseRequest(v2?'publish':action,body,{v2});
  try {
   if (action==='publish' || v2) return await this.#publish(claims,q,v2);
   if (action==='admit') return await this.#admit(claims,q);
   return await this.repository.transaction(async db=>{
    const actor=await this.#authority(db,claims);
    const {head,snapshot}=action==='install'&&this.repository.r1?
     await this.repository.r1.archivedDownload(db,actor,q.operationId,q.manifestHash):await this.#current(db,q.scope,{lock:action==='install'});
    const entry=this.#course(snapshot,q.courseId,q.courseRevisionId);
    if (entry.course.schemaVersion===2) {
     if (action!=='get' || !this.contentV2) fail('V2_COURSE_REQUIRED',409);
     return this.contentV2.courseStatus(db,actor,head,entry);
    }
    const installations=await this.#installed(db,actor,entry);
    if (action==='install') return this.#confirm(db,actor,q,entry,installations);
    return {
     source:'authoritative-sql',head,entry,
     installations:entry.course.programs.map(({stepId},index)=>({stepId,receipt:installations[index]?.receipt??null})),
     nextInstallationStepId:entry.course.programs[installations.indexOf(null)]?.stepId??null,
    };
   });
  } catch (error) {
   if (error.code==='40001' || error.code==='23505') fail('COURSE_CONCURRENT_WRITE',409);
   throw error;
  }
 }

 async #publish(claims,q,v2) {
  return this.repository.transaction(async db=>{
   const actor=await this.#authority(db,claims,{lock:Boolean(this.capsuleJobs || this.contentV2)});
   if (!publicationRoles.has(actor.role)) fail('PUBLISH_DENIED',403);
   const requestHash=digest(q),key=(v2?'course-publication-v2:':'course-publication:')+digest([actor.uid,q.requestId]);
   const prior=await readReceipt(db,key);
   if (prior) return replay(prior,requestHash);
   const {head,snapshot}=await this.#current(db,q.scope,{lock:true});
   if (head.catalogRevision!==q.expectedCatalogRevision) fail('REVISION_CONFLICT',409);
   const current=snapshot.items.find(item=>item.contentId===q.courseId);
   if (current && !current.course) fail('COURSE_ID_ALREADY_USED',409);
   if ((current?.revisionId??null)!==q.expectedCourseRevisionId) fail('COURSE_REVISION_CHANGED',409);
   if (current && current.course.schemaVersion!==(v2?2:1)) fail('COURSE_FORMAT_CONFLICT',409);
   if (q.courseId.startsWith('p22-v2-') || (v2 && !this.contentV2)) fail('V2_COURSE_REQUIRED',409);
   const entry=courseEntry(q.courseId,q.definition,snapshot.items,head.catalogRevision+1,{v2});
   if (v2) await this.contentV2.assertCoursePins(db,snapshot,entry);
   else if (this.capsuleJobs) {
    const items=new Map(snapshot.items.map(item=>[item.contentId,item]));
    await this.capsuleJobs.assertArchivePins(db,q.scope,entry.dependencies.map(dep=>items.get(dep.contentId)));
   }
   const {metadataRevisionId,...metadata}=metadataProjection(current);
   if (metadataRevisionId!==undefined) Object.assign(entry,metadata,{
    metadataRevisionId:metadataRevision(q.scope,entry,metadata),
   });
   let options;
   if(q.schemaVersion===2){
    if(!this.repository.r1||actor.product!=='MASTER')fail('PUBLISH_DENIED',403);
    await this.repository.assertCatalogProjectionWriter(db);
    if(q.expectedSnapshotId!==head.snapshotId)fail('PROJECTION_BASE_CHANGED',409);
    const projection=await this.repository.readCatalogProjectionCompanion(db,head);
    if(!projection||projection.head.snapshotId!==q.expectedProjectionId)fail('PROJECTION_BASE_CHANGED',409);
    if(current?.sha256===entry.sha256)fail('PROJECTION_EDITORIAL_USE_METADATA',409);
    assertEditorialRefs(q.editorial,[{type:'course',logicalId:entry.contentId,revisionId:entry.revisionId,sha256:entry.sha256}]);
    const verifiedCovers=await this.repository.projectionEditorialCovers(db,actor,q.editorial);
    options={editorial:q.editorial,expectedProjectionId:q.expectedProjectionId,verifiedCovers};
   }
   let committed=head;
   if (current?.sha256!==entry.sha256) {
    if (snapshot.items.some(item=>item.dependencies.some(ref=>ref.contentId===q.courseId))) {
     fail('COURSE_DEPENDENT_REFERENCE',409);
    }
    committed=await this.repository.commitCatalogMutation(db,{
     ...snapshot,catalogRevision:head.catalogRevision+1,createdAt:new Date(this.repository.clock()*1000).toISOString(),
     items:current ? snapshot.items.map(item=>item===current?entry:item) : [...snapshot.items,entry],
    },head,options);
   }
   const receipt={source:'authoritative-sql',receiptId:key,requestId:q.requestId,courseId:q.courseId,
    courseRevisionId:current?.sha256===entry.sha256 ? current.revisionId : entry.revisionId,head:committed};
   if(q.schemaVersion===2){
    const companion=await this.repository.readCatalogProjectionCompanion(db,committed);
    if(!companion)fail('PROJECTION_COMPANION_REQUIRED',409);
    Object.assign(receipt,{projectionHead:companion.head,
     projectionEditorial:{expectedProjectionId:q.expectedProjectionId,editorial:q.editorial}});
   }
   await insertReceipt(db,key,requestHash,receipt);
   return receipt;
  });
 }

 async #admit(claims,q) {
  const prepared=await this.repository.transaction(async db=>{
   const actor=await this.#authority(db,claims);
   const {head,snapshot}=await this.#current(db,q.scope);
   if (head.snapshotId!==q.snapshotId) fail('PACKAGE_SNAPSHOT_CHANGED',409);
   const entry=this.#course(snapshot,q.courseId,q.courseRevisionId);
   if (entry.course.schemaVersion===2) fail('V2_COURSE_REQUIRED',409);
   const installed=await this.#installed(db,actor,entry);
   const index=this.#step(entry,installed,q.stepId);
   const step=entry.course.programs[index];
   if (q.reuseInstalled && installed[index]) return {state:'installed',receipt:installed[index].receipt};
   const item=snapshot.items.find(item=>item.contentId===step.catalogItemId);
   const manifest=courseProgramManifest(step,item),manifestHash=digest(manifest);
   return {
    state:'transfer',command:{operationId:operationId(head.snapshotId,manifestHash,lastTransfer(installed[index])),
     direction:'download',snapshotId:head.snapshotId,manifestHash,manifest},
   };
  });
  if (prepared.state==='installed') return prepared;
  // The existing gate atomically checks the same HEAD and current SQL authority.
  // Any intervening catalogue mutation fails closed before it issues an admission.
  const admission=await this.admission.admit(claims,prepared.command,{course:true});
  return {...prepared,admission};
 }

 async #confirm(db,actor,q,entry,installed) {
  const index=this.#step(entry,installed,q.stepId),step=entry.course.programs[index];
  if (q.localCommit.programId!==step.programId || q.localCommit.programRevisionId!==step.programRevisionId ||
      q.localCommit.zipSha256!==step.zipSha256) fail('COURSE_INSTALL_EVIDENCE_MISMATCH',409);
  const fingerprint=digest(q),key='course-install-request:'+digest([authorityKey(actor),q.requestId]);
  const prior=await readReceipt(db,key);
  if (prior) return replay(prior,fingerprint);
  const saved=(await db.query(
   'SELECT role_version,installation_generation,direction,manifest_hash,manifest,cancelled FROM p22_stage26.package_admissions WHERE uid=$1 AND iid=$2 AND operation_id=$3',
   [actor.uid,actor.iid,q.operationId])).rows[0];
  const closed=await readReceipt(db,packageMediaReceiptKey(actor,q.operationId));
  const packet=saved?.manifest;
  const {root,files} = packet?.manifest??{};
  const previousTransfer=lastTransfer(installed[index]);
  if (!saved || saved.cancelled || saved.direction!=='download' ||
      (!this.repository.r1&&(Number(saved.role_version)!==actor.roleVersion ||
      Number(saved.installation_generation)!==actor.installationGeneration)) ||
      saved.manifest_hash!==q.manifestHash || !packet?.manifest ||
      digest(packet.manifest)!==q.manifestHash ||
      (q.transferReceiptId!==previousTransfer &&
       q.operationId!==operationId(packet.snapshotId,q.manifestHash,previousTransfer)) ||
      root?.contentId!==step.catalogItemId || root.revisionId!==step.zipSha256 || root.sha256!==step.zipSha256 ||
      files?.length!==1 || closed?.fingerprint!==q.manifestHash || closed.payload?.receiptId!==q.transferReceiptId ||
      closed.payload?.direction!=='download' || closed.payload?.verified!==true ||
      closed.payload?.operationId!==q.operationId || closed.payload?.manifestHash!==q.manifestHash ||
      closed.payload?.files!==files.length) fail('COURSE_DOWNLOAD_RECEIPT_REQUIRED',409);
  const program=programKey(step), installedId=installationKey(actor,step);
  const receipt=installed[index]?.receipt??{
   source:'authoritative-sql',status:'CONFIRMED',receiptId:installedId,
   installedAt:new Date(this.repository.clock()*1000).toISOString(),program,
   transferReceiptId:q.transferReceiptId,localEvidence:'client-reported-commit',
  };
  if (!installed[index]) {
   // Keep the canonical account for future distinct program counts without exposing it.
   await insertReceipt(db,installedId,digest(program),{accountUid:actor.uid,receipt});
   await recordProgramInstall(this.repository,db,actor,receipt,{legacyProgramId:program.programId});
  } else if (q.transferReceiptId!==previousTransfer) {
   // Preserve the installation event and advance only the deterministic transfer
   // slot, so a later report of local loss starts a fresh job.
   await db.query('UPDATE p22_stage26.receipts SET payload=$2 WHERE key=$1',
    [installedId,{...installed[index],lastTransferReceiptId:q.transferReceiptId}]);
  }
  await insertReceipt(db,key,fingerprint,receipt);
  return receipt;
 }
}
