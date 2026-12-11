import {digest,validateSnapshot,buildCatalogProjectionV2} from '../core/contracts.mjs';
import {courseEntry} from '../core/course.mjs';
import {blobFile,capability,descriptorFields,descriptorValid,exactPin,fields,inspectMeta,same,sha,childCapability,childRequest,childProjectionBinding} from '../core/capsule_meta_v2.mjs';
import {identifier,packageMediaReceiptKey,packageScope,revisionId} from '../core/package_manifest.mjs';
import {metadataProjection,metadataRevision,parseProjectionEditorial,assertEditorialRefs,projectionRefKey,qualifiedProjectionSource} from '../core/catalog_metadata.mjs';
import {capsuleProjectionFacts,cascadeAffectedRoots} from '../core/capsule_models.mjs';
import {checkSession,fail} from '../core/security.mjs';
import {packageTtlSec,v2Operation} from './package_admission.mjs';
import {recordProgramInstall,recordProgramRelease,completionRequest,completionOriginMatches,insertCompletionOrigin,readCompletionOrigin,commitCompletion,readCompletionFacts,readCourseLineage} from './admin_facts.mjs';

const publisher=role=>['OWNER','ADMIN'].includes(role);
const receipt=async(db,key)=>(await db.query('SELECT fingerprint,payload FROM p22_stage26.receipts WHERE key=$1',[key])).rows[0];
const insertReceipt=(db,key,fingerprint,payload)=>db.query('INSERT INTO p22_stage26.receipts VALUES($1,$2,$3)',[key,fingerprint,payload]);
const owner=actor=>[actor.uid,actor.iid,actor.roleVersion,actor.installationGeneration];
const keyOf=(actor,operationId)=>[actor.uid,actor.iid,operationId];
const fileDescriptor=file=>Object.fromEntries(descriptorFields.map(key=>[key,file[key]]));
const alias=file=>blobFile(file).contentId;
const blobKey=(scope,file)=>[scope,file.sha256,file.byteLength];
const courseKey=(course,stepId,pin)=>({courseId:course.contentId,courseRevisionId:course.revisionId,stepId,pin});
const installOwner=actor=>actor.durableR1?[actor.uid,actor.iid,actor.installationGeneration]:owner(actor);
const installedKey=(actor,course)=>'v2-course-installed:'+digest([installOwner(actor),course]);
const ref=({contentId,revisionId,sha256})=>({contentId,revisionId,sha256});
const serial=error=>['40001','23505','40P01'].includes(error?.code);

// Exact canonical course reconstruction. No data writes or new authority.
export function rebuildCascadeCourses(snapshot,old,replacement,affected,edition){
 const oldPin={...ref(old),closureHash:old.capsuleV2.closureHash};
 const pin={...ref(replacement),closureHash:replacement.capsuleV2.closureHash};
  const affectedIds=new Set(affected.map(i=>i.contentId));
  const items=snapshot.items.map(i=>i===old?replacement:i);
  const courses=[],carriedCourses=new Map();
  for(const item of snapshot.items){
   if(item===old)continue;
   const direct=item.dependencies.some(d=>d.contentId===old.contentId);
   if(!affectedIds.has(item.contentId)&&!direct)continue;
   if(!affectedIds.has(item.contentId)||!direct||item.course?.schemaVersion!==2||
      old.capsuleV2.roots[0]?.type!=='template'||replacement.capsuleV2.roots[0]?.type!=='template'||
      snapshot.items.some(other=>other.dependencies.some(d=>d.contentId===item.contentId)))
    fail('V2_ACTIVE_DEPENDENT',409);
   let count=0;
   const {schemaVersion,...definition}=item.course;
   const programs=definition.programs.map(step=>{
    if(step.pin.contentId!==old.contentId)return step;
    if(!same(step.pin,oldPin)||step.programId!==replacement.capsuleV2.roots[0].logicalId)fail('V2_ACTIVE_DEPENDENT',409);
    count++;return {...step,pin:pin};
   });
   if(count!==1)fail('V2_ACTIVE_DEPENDENT',409);
   const rebuilt=courseEntry(item.contentId,{...definition,programs},items,edition,{v2:true});
   const {metadataRevisionId,...metadata}=metadataProjection(item);
   if(metadataRevisionId!==undefined)Object.assign(rebuilt,metadata,{metadataRevisionId:metadataRevision(snapshot.scope,rebuilt,metadata)});
   items[items.indexOf(item)]=rebuilt;
   courses.push(rebuilt);
   const oldRef={type:'course',logicalId:item.contentId,revisionId:item.revisionId,sha256:item.sha256};
   const newRef={type:'course',logicalId:rebuilt.contentId,revisionId:rebuilt.revisionId,sha256:rebuilt.sha256};
   carriedCourses.set(projectionRefKey(newRef),oldRef);
  }
 return {items,courses,carriedCourses};
}

export class ContentV2 {
 constructor(repository,admission,store) { Object.assign(this,{repository,admission,store}); }

 async #actor(db,claims,write=false) {
  const actor=await this.repository.lockedSession(claims.sid,db);
  checkSession(actor,claims,this.repository.clock());
  if (write && !publisher(actor.role)) fail('PUBLISH_DENIED',403);
  return actor;
 }
 async #head(db,scope,{lock=false,expected}={}) {
  const row=(await db.query('SELECT version,payload FROM p22_stage26.heads WHERE scope=$1'+(lock?' FOR UPDATE':''),[scope])).rows[0];
  if (row && (Number(row.version)!==row.payload.catalogRevision || row.payload.scope!==scope)) fail('HEAD_INTEGRITY_FAILURE');
  if (expected!==undefined && (row?.payload.snapshotId??null)!==expected) fail('V2_HEAD_CHANGED',409);
  return row?.payload??null;
 }
 async #snapshot(db,head) {
  return head ? this.repository.catalogSnapshot(db,head) : {items:[]};
 }
 async #meta(db,scope,pin) {
  const row=(await db.query(`SELECT sha256,closure_hash,payload FROM p22_stage26.v2_meta
   WHERE scope=$1 AND content_id=$2 AND revision_id=$3`,[scope,pin.contentId,pin.revisionId])).rows[0];
  if (!row || row.sha256!==pin.sha256 || row.closure_hash!==pin.closureHash ||
      digest(row.payload)!==pin.sha256 || row.payload.closureHash!==pin.closureHash || row.payload.scope!==scope) {
   fail('V2_META_PIN_INVALID',409);
  }
  const refs=(await db.query(`SELECT sha256,byte_length FROM p22_stage26.v2_blob_refs
   WHERE scope=$1 AND content_id=$2 AND revision_id=$3 ORDER BY sha256`,[scope,pin.contentId,pin.revisionId])).rows;
  if (!same(refs.map(row=>[row.sha256,Number(row.byte_length)]),row.payload.files.map(file=>[file.sha256,file.byteLength]))) fail('V2_META_PIN_INVALID',409);
  return row.payload;
 }
 async #blob(db,scope,file,lock=false) {
  const row=(await db.query(`SELECT * FROM p22_stage26.v2_blobs WHERE scope=$1 AND sha256=$2`+(lock?' FOR UPDATE':''),[scope,file.sha256])).rows[0];
  if (row && (row.mime!==file.mime || Number(row.byte_length)!==file.byteLength)) fail('V2_BLOB_DESCRIPTOR_CONFLICT',409);
  return row;
 }
 async #locator(db,file) {
  return (await db.query(`SELECT drive_file_id FROM p22_stage26.published_media
   WHERE content_id=$1 AND revision_id=$2 AND sha256=$2 AND byte_length=$3 AND mime=$4`,
  [alias(file),file.sha256,file.byteLength,file.mime])).rows[0]?.drive_file_id;
 }
 async #available(db,scope,file,{checkStorage=false}={}) {
  const row=await this.#blob(db,scope,file);
  const locator=row && !row.lease && await this.#locator(db,file);
  if (!locator) fail('V2_BLOB_UNAVAILABLE',409);
  // The provider version is diagnostic only; immutable bytes and the SQL binding are authoritative.
  if (checkStorage) await (await this.store()).verifiedObjectVersion(locator,file);
  return locator;
 }
 async #assertPlanBinding(db,p,file) {
  // Older durable plans have no locator pins; revalidate the existing binding instead of comparing Drive counters.
  const locator=await this.#available(db,p.scope,file,{checkStorage:!p.locators});
  if (p.locators && locator!==p.locators[file.sha256]) fail('V2_STORAGE_BINDING_CHANGED',409);
 }
 async #saveBinding(db,scope,file,fileId,version) {
  // One stable transport alias per scope/hash. Logical ids and historical META refs remain untouched.
  const result=await db.query(`INSERT INTO p22_stage26.published_media VALUES($1,$2,$2,$3,$4,$5)
   ON CONFLICT(content_id,revision_id) DO UPDATE SET drive_file_id=excluded.drive_file_id
   WHERE published_media.sha256=excluded.sha256 AND published_media.byte_length=excluded.byte_length
   AND published_media.mime=excluded.mime RETURNING drive_file_id`,[alias(file),file.sha256,file.byteLength,file.mime,fileId]);
  if (!result.rows.length) fail('V2_BLOB_DESCRIPTOR_CONFLICT',409);
  await db.query(`UPDATE p22_stage26.v2_blobs SET storage_version=$4,lease=NULL
   WHERE scope=$1 AND sha256=$2 AND byte_length=$3`,[...blobKey(scope,file),version]);
 }
 async #verified(fileId,file) {
  if (!fileId) return null;
  try {return {version:await (await this.store()).verifiedObjectVersion(fileId,file)};}
  catch (error) {if (error.code==='DRIVE_FILE_NOT_FOUND') return null;throw error;}
 }
 async #reserve(db,actor,scope,file,operationId,expiresAt) {
  await db.query(`INSERT INTO p22_stage26.v2_blobs(scope,sha256,byte_length,mime) VALUES($1,$2,$3,$4)
   ON CONFLICT DO NOTHING`,[...blobKey(scope,file),file.mime]);
  const row=await this.#blob(db,scope,file,true);
  if (!row.lease) {
   const locator=await this.#locator(db,file);
   if (await this.#verified(locator,file)) return false;
  }
  if (row.lease) {
   const old=(await db.query(`SELECT a.cancelled,m.drive_file_id FROM p22_stage26.package_admissions a
    LEFT JOIN p22_stage26.package_media m ON (a.uid,a.iid,a.operation_id,m.sha256)=(m.uid,m.iid,m.operation_id,$4)
    WHERE (a.uid,a.iid,a.operation_id)=($1,$2,$3)`,[...row.lease.actor.slice(0,2),row.lease.operationId,file.sha256])).rows[0];
   // A previous response may have been lost after the provider committed exactly these bytes.
   if (row.lease.expiresAt>this.repository.clock() && old && !old.cancelled) fail('V2_BLOB_LEASE_HELD',409);
   const verified=await this.#verified(old?.drive_file_id,file);
   if (verified) {
    await this.#saveBinding(db,scope,file,old.drive_file_id,verified.version);
    return false;
   }
  }
  await db.query(`UPDATE p22_stage26.v2_blobs SET lease=$4
   WHERE scope=$1 AND sha256=$2 AND byte_length=$3`,[...blobKey(scope,file),{actor:owner(actor),operationId,expiresAt}]);
  return true;
 }
 async #load(db,actor,operationId) {
  const row=(await db.query(`SELECT * FROM p22_stage26.v2_plans
   WHERE (uid,iid,operation_id)=($1,$2,$3)`,keyOf(actor,operationId))).rows[0];
  if (!row) fail('V2_PLAN_NOT_FOUND',404);
  if(this.repository.r1&&row.payload?.direction==='download'){
   await this.repository.r1.assertDownload(db,actor,operationId,{planHash:row.plan_hash});
  }else{
   if (Number(row.role_version)!==actor.roleVersion || Number(row.installation_generation)!==actor.installationGeneration) fail('V2_PLAN_REVOKED',403);
   if (digest(row.payload)!==row.plan_hash || !same(row.payload.actor,owner(actor))) fail('V2_PLAN_INTEGRITY');
   if(this.repository.r1)await this.repository.r1.assertUpload(db,actor,operationId);
  }
  return row;
 }
 async #stillCurrent(db,row) {
  const p=row.payload;
  if (row.cancelled) fail('V2_PLAN_EXPIRED',409);
  if(this.repository.r1&&p.direction==='download')return;
  if (p.expiresAt<=this.repository.clock()) fail('V2_PLAN_EXPIRED',409);
  await this.#head(db,p.scope,{expected:p.snapshotId});
  if (p.transfer) {
   const packet=(await db.query(`SELECT cancelled FROM p22_stage26.package_admissions
    WHERE (uid,iid,operation_id)=($1,$2,$3)`,[p.actor[0],p.actor[1],p.operationId])).rows[0];
   if (!packet || packet.cancelled) fail('V2_PLAN_CANCELLED',409);
  }
 }
 async #assertPreviousSteps(db,actor,course) {
  if (!course) return;
  for (const previous of course.previous) {
   if (!await receipt(db,installedKey(actor,previous))) fail('COURSE_PREVIOUS_INSTALL_REQUIRED',409);
  }
 }
 async #selectCourse(db,actor,snapshot,q) {
  const course=snapshot.items.find(item=>item.contentId===q.courseId && item.course?.schemaVersion===2);
  if (!course || course.revisionId!==q.courseRevisionId) fail('COURSE_REVISION_CHANGED',409);
  const index=course.course.programs.findIndex(step=>step.stepId===q.stepId);
  if (index<0) fail('COURSE_STEP_NOT_FOUND',404);
  const picked=course.course.programs[index],earlier=course.course.programs.slice(0,index);
  const pins=step=>courseKey(course,step.stepId,step.pin);
  const courseStep={...pins(picked),previous:earlier.map(pins)};
  await this.#assertPreviousSteps(db,actor,courseStep);
  return courseStep;
 }
 async #plan(claims,q,direction,byCourse) {
  const write=direction==='upload';
  if (!identifier(q?.requestId) || !((revisionId(q.snapshotId)) || (write && q.snapshotId===null))) fail('V2_PLAN_INVALID',422);
  const editorialVariant=write&&q.schemaVersion===2;
  if (write ? !fields(q,'scope','requestId','snapshotId','contentId','meta',...(editorialVariant?['schemaVersion','expectedProjectionId','editorial']:[])) :
   !fields(q,'scope','requestId','snapshotId','present',...(byCourse?['courseId','courseRevisionId','stepId']:['pin'])) ||
   !Array.isArray(q.present) || q.present.length>64 || q.present.some(f=>!descriptorValid(f)) ||
   new Set(q.present.map(file=>file.sha256)).size!==q.present.length ||
   (byCourse? !identifier(q.courseId) || !identifier(q.stepId) || !sha(q.courseRevisionId) : !exactPin(q.pin))) fail('V2_PLAN_INVALID',422);
  if(editorialVariant){
   if(!revisionId(q.expectedProjectionId)||!revisionId(q.snapshotId))fail('PROJECTION_BASE_CHANGED',409);
   parseProjectionEditorial(q.editorial);
  }
  return this.repository.transaction(async db=>{
   const actor=await this.#actor(db,claims,write);
   const legacyHead=this.repository.r1?null:await this.#head(db,q.scope,{lock:write,expected:q.snapshotId});
   const operationId='p22-v2-'+digest([!write&&this.repository.r1?installOwner(actor):owner(actor),direction,byCourse,q.requestId]);
   const saved=(await db.query(`SELECT fingerprint FROM p22_stage26.v2_plans
    WHERE (uid,iid,operation_id)=($1,$2,$3)`,keyOf(actor,operationId))).rows[0];
   if (saved) {
    if (saved.fingerprint!==digest(q)) fail('IDEMPOTENCY_CONFLICT',409);
    const row=await this.#load(db,actor,operationId);
    await this.#stillCurrent(db,row);
    return this.#view(row);
   }
   const head=this.repository.r1?await this.#head(db,q.scope,{lock:write,expected:q.snapshotId}):legacyHead;
   const snapshot=await this.#snapshot(db,head);
   let pin,meta,course=null;
   if (write) {
    ({pin,payload:meta}=inspectMeta(q.scope,q.contentId,q.meta));
    const old=snapshot.items.find(item=>item.contentId===q.contentId);
    if (old && !old.capsuleV2) fail('V2_LEGACY_ID_IN_USE',409);
    if(editorialVariant){
     if(!this.repository.r1||actor.product!=='MASTER'||!head)fail('PUBLISH_DENIED',403);
     await this.repository.assertCatalogProjectionWriter(db);
     const prior=await this.repository.readCatalogProjectionCompanion(db,head);
     if(!prior||prior.head.snapshotId!==q.expectedProjectionId)fail('PROJECTION_BASE_CHANGED',409);
     const nodes=capsuleProjectionFacts(meta.manifest,meta.files).nodes.map(n=>n.ref);
     const previous=new Set(prior.snapshot.nodes.map(n=>projectionRefKey(n.ref)));
     const fresh=nodes.filter(n=>!previous.has(projectionRefKey(n)));
     assertEditorialRefs(q.editorial,fresh);
     if(fresh.length!==q.editorial.cards.length)fail('PROJECTION_CARD_SOURCE_REQUIRED',409);
     const cats=new Set(prior.snapshot.categories.map(c=>c.id));
     if(q.editorial.cards.some(x=>x.card.categoryIds.some(id=>!cats.has(id))))fail('PROJECTION_CATEGORY_REQUIRED',409);
     await this.repository.projectionEditorialCovers(db,actor,q.editorial);
    }
   } else {
    if (byCourse) course=await this.#selectCourse(db,actor,snapshot,q);
    pin=course?.pin??q.pin;
    const item=snapshot.items.find(item=>item.contentId===pin.contentId && item.revisionId===pin.revisionId);
    if (!item || item.sha256!==pin.sha256 || item.capsuleV2?.closureHash!==pin.closureHash) fail('V2_NOT_PUBLISHED',403);
    meta=await this.#meta(db,q.scope,pin);
   }
   const locators={},missing=[],reused=[],expiresAt=this.repository.clock()+packageTtlSec;
   const present=new Map(q.present?.map(file=>[file.sha256,file]));
   for (const file of meta.files) {
    if (write) {
     (await this.#reserve(db,actor,q.scope,file,operationId,expiresAt)?missing:reused).push(file);
    } else {
     // A local exact-byte hint suppresses transfer, but only after complete graph and ACL resolution.
     locators[file.sha256]=await this.#available(db,q.scope,file,{checkStorage:!same(present.get(file.sha256),file)});
     (same(present.get(file.sha256),file)?reused:missing).push(file);
    }
   }
   let transfer=null;
   if (missing.length) {
    const manifest={schemaVersion:1,...(write?{}:{root:ref(pin)}),files:missing.map(blobFile)};
    transfer={operationId,direction,...(write?{}:{snapshotId:q.snapshotId}),manifestHash:digest(manifest),manifest};
    await this.admission.admitV2(db,actor,transfer,expiresAt);
   }
   const payload={capability,operationId,direction,scope:q.scope,snapshotId:q.snapshotId,actor:owner(actor),
    expiresAt,pin,meta,course,missing,reused,transfer,locators,
    ...(editorialVariant?{projectionEditorial:{expectedProjectionId:q.expectedProjectionId,editorial:q.editorial}}:{})};
   const planHash=digest(payload);
   await db.query(`INSERT INTO p22_stage26.v2_plans(uid,iid,operation_id,fingerprint,plan_hash,payload,role_version,installation_generation) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
    [...keyOf(actor,operationId),digest(q),planHash,payload,actor.roleVersion,actor.installationGeneration]);
   if(this.repository.r1){
    if(write)await this.repository.r1.bindUpload(db,actor,operationId);
    else await this.repository.r1.bindDownload(db,actor,operationId);
   }
   return this.#view({plan_hash:planHash,payload});
  });
 }
 #view(row) {
  if(row.payload.child){
   const p=row.payload;
   return {capability:childCapability,operationId:p.operationId,direction:p.direction,scope:p.scope,
    snapshotId:p.snapshotId,projectionId:p.projectionId,expiresAt:p.expiresAt*1000,
    planHash:row.plan_hash,durable:true,child:p.child,missing:p.missing,reused:p.reused,transfer:p.transfer};
  }
  const {actor,expiresAt,course,versions,locators,...view}=row.payload;
  const {previous,...courseView}=course??{};
  return {...view,expiresAt:expiresAt*1000,course:course?courseView:null,planHash:row.plan_hash,...(this.repository.r1&&row.payload.direction==='download'?{durable:true}:{})};
 }
 async validateTransfer(db,actor,admission) {
  const row=await this.#load(db,actor,admission.operation_id),p=row.payload;
  await this.#stillCurrent(db,row);
  if (!same(p.transfer,admission.manifest) || p.transfer.manifestHash!==admission.manifest_hash) fail('V2_PLAN_INTEGRITY');
  if (p.direction==='download') {
   for (const file of p.missing) await this.#assertPlanBinding(db,p,file);
  } else {
   const done=await receipt(db,packageMediaReceiptKey(actor,p.operationId));
   if (!done) for (const file of p.missing) {
    const blob=await this.#blob(db,p.scope,file);
    if (!same(blob?.lease,{actor:owner(actor),operationId:p.operationId,expiresAt:p.expiresAt})) fail('V2_LEASE_LOST',409);
   }
  }
 }
 async commitBlob(db,actor,admit,file,driveId) {
  const row=await this.#load(db,actor,admit.operationId),p=row.payload;
  const blob=await this.#blob(db,p.scope,file,true);
  if (!same(blob?.lease,{actor:owner(actor),operationId:p.operationId,expiresAt:p.expiresAt})) fail('V2_LEASE_LOST',409);
  const version=await (await this.store()).verifiedObjectVersion(driveId,file);
  await this.#saveBinding(db,p.scope,file,driveId,version);
 }

 async #childContext(db,q){
  // Child effects are not enabled in the production composition until
  // independent current deny/effect and archive gates have been accepted.
  if(this.repository.childEffectsEnabled!==true||!this.repository.r1)fail('V2_CHILD_EFFECT_HOLD',409);
  const head=await this.#head(db,q.scope,{expected:q.snapshotId});
  if(!head)fail('V2_CHILD_MAPPING_REQUIRED',409);
  const snapshot=await this.#snapshot(db,head);
  const projection=await this.repository.readCatalogProjectionCompanion(db,head);
  if(!projection)fail('V2_CHILD_MAPPING_REQUIRED',409);
  const meta=await this.#meta(db,q.scope,q.parentPin);
  return {...childProjectionBinding(head,snapshot,projection,meta,q),meta};
 }
 // Called inside every existing R1 binding/lookup/transfer transaction.
 // Re-resolve the exact current projection, rather than trusting saved hints.
 async resolveChildBinding(db,p){
  if(!p?.child||!same(p.pin,p.child.parentPin)||p.direction!=='download'||p.course!==null)
   fail('V2_CHILD_MAPPING_REQUIRED',409);
  const q={scope:p.scope,snapshotId:p.snapshotId,projectionId:p.projectionId,
   parentPin:p.pin,node:p.child.node,subgraphHash:p.child.subgraphHash};
  const verified=await this.#childContext(db,q);
  if(!same(verified.meta,p.meta)||!same(verified.child,p.child)||
     !same(verified.denyBinding,p.denyBinding))fail('V2_CHILD_MAPPING_REQUIRED',409);
  const partition=[...p.missing,...p.reused].sort((a,b)=>a.sha256.localeCompare(b.sha256));
  if(!same(partition,p.child.files)||
     !same(Object.keys(p.locators).sort(),p.child.files.map(f=>f.sha256).sort()))fail('V2_PLAN_INTEGRITY',409);
  const manifest={schemaVersion:1,root:ref(p.pin),files:p.missing.map(blobFile)};
  const transfer=p.missing.length?{operationId:p.operationId,direction:'download',
   snapshotId:p.snapshotId,manifestHash:digest(manifest),manifest}:null;
  if(!same(p.transfer,transfer))fail('V2_PLAN_INTEGRITY',409);
  return verified.denyBinding;
 }
 async #childAdmit(claims,body){
  const q=childRequest(body);
  return this.repository.transaction(async db=>{
   const actor=await this.#actor(db,claims,false);
   if(actor.product!=='CLIENT'||actor.role!=='CLIENT'||!actor.durableR1||
      this.repository.childEffectsEnabled!==true)fail('V2_CHILD_EFFECT_HOLD',409);
   const operationId='p22-v2-'+digest([installOwner(actor),'child-download',q.requestId]);
   const old=(await db.query('SELECT fingerprint FROM p22_stage26.v2_plans WHERE (uid,iid,operation_id)=($1,$2,$3)',keyOf(actor,operationId))).rows[0];
   if(old){
    if(old.fingerprint!==digest(q))fail('IDEMPOTENCY_CONFLICT',409);
    const row=await this.#load(db,actor,operationId);
    if(!row.payload.child)fail('V2_PLAN_INTEGRITY',409);
    await this.#stillCurrent(db,row);return this.#view(row);
   }
   const {meta,child,denyBinding}=await this.#childContext(db,q);
   const locators={},missing=[],reused=[],expiresAt=this.repository.clock()+packageTtlSec;
   const present=new Map(q.present.map(f=>[f.sha256,f]));
   for(const f of child.files){
    locators[f.sha256]=await this.#available(db,q.scope,f,{checkStorage:!same(present.get(f.sha256),f)});
    (same(present.get(f.sha256),f)?reused:missing).push(f);
   }
   let transfer=null;
   if(missing.length){
    const manifest={schemaVersion:1,root:ref(q.parentPin),files:missing.map(blobFile)};
    transfer={operationId,direction:'download',snapshotId:q.snapshotId,manifestHash:digest(manifest),manifest};
    await this.admission.admitV2(db,actor,transfer,expiresAt);
   }
   const payload={capability:childCapability,operationId,direction:'download',scope:q.scope,snapshotId:q.snapshotId,
    projectionId:q.projectionId,actor:owner(actor),expiresAt,pin:q.parentPin,meta,course:null,
    child,denyBinding,missing,reused,transfer,locators};
   const planHash=digest(payload);
   await db.query('INSERT INTO p22_stage26.v2_plans(uid,iid,operation_id,fingerprint,plan_hash,payload,role_version,installation_generation) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
    [...keyOf(actor,operationId),digest(q),planHash,payload,actor.roleVersion,actor.installationGeneration]);
   await this.repository.r1.bindDownload(db,actor,operationId);
   return this.#view({plan_hash:planHash,payload});
  });
 }
 async #finishChild(db,actor,row,q,action){
  const p=row.payload,ch=p.child;
  if(action!=='install'||actor.product!=='CLIENT'||actor.role!=='CLIENT'||!actor.durableR1||
     !same(q.localCommit,{parentPin:ch.parentPin,node:ch.node,subgraphHash:ch.subgraphHash,files:ch.files,atomicCommit:true}))
   fail('V2_CHILD_COMMIT_MISMATCH',409);
  await this.#stillCurrent(db,row);
  const transferReceiptId=p.transfer?packageMediaReceiptKey(actor,p.operationId):null;
  if(q.transferReceiptId!==transferReceiptId)fail('V2_TRANSFER_RECEIPT_REQUIRED',409);
  if(p.transfer){
   const closed=await receipt(db,transferReceiptId);
   if(closed?.fingerprint!==p.transfer.manifestHash||!same(closed.payload,
    {receiptId:transferReceiptId,operationId:p.operationId,manifestHash:p.transfer.manifestHash,
     direction:'download',files:p.missing.length,verified:true}))fail('V2_TRANSFER_RECEIPT_REQUIRED',409);
  }
  for(const f of ch.files)await this.#assertPlanBinding(db,p,f);
  const key='v2-child-install:'+digest([installOwner(actor),p.operationId]);
  const payload={source:'authoritative-sql',status:'CHILD_INSTALLED',receiptId:key,operationId:p.operationId,
   planHash:row.plan_hash,parentPin:ch.parentPin,node:ch.node,subgraphHash:ch.subgraphHash,
   transferReceiptId,localEvidence:'client-reported-atomic-commit'};
  const old=await receipt(db,key);
  if(old){if(old.fingerprint!==digest(q)||!same(old.payload,payload))fail('IDEMPOTENCY_CONFLICT',409);return old.payload;}
  await insertReceipt(db,key,digest(q),payload);
  return payload;
 }
 async #finish(claims,q,action) {
  const install=action==='install', publish=action==='publish',cascade=publish&&q.schemaVersion===2;
  if (!fields(q,'scope','operationId','planHash','transferReceiptId',...(install?['localCommit']:publish?['requestId','expectedRevision',...(cascade?['schemaVersion','expectedSnapshotId','cascadeHash']:[])]:[])) ||
   !v2Operation(q.operationId) || !sha(q.planHash) ||
   !(q.transferReceiptId===null || /^package-media:[a-f0-9]{64}$/.test(q.transferReceiptId)) ||
   (publish && (!Number.isSafeInteger(q.expectedRevision) || q.expectedRevision<0 || !identifier(q.requestId))) ||
   (cascade&&(!revisionId(q.expectedSnapshotId)||!sha(q.cascadeHash)))) fail('V2_FINALIZE_INVALID',422);
  return this.repository.transaction(async db=>{
   const actor=await this.#actor(db,claims,!install),row=await this.#load(db,actor,q.operationId),p=row.payload;
   if (row.plan_hash!==q.planHash || (install?'download':'upload')!==p.direction || q.scope!==p.scope) fail('V2_PLAN_MISMATCH',409);
   if(p.child)return this.#finishChild(db,actor,row,q,action);
   const key=publish?'v2-publish:'+digest([owner(actor),q.requestId]) : `v2-${action}:`+digest([install?installOwner(actor):owner(actor),p.operationId]);
   const prior=await receipt(db,key);
   if (prior) {
    if (prior.fingerprint!==digest(q)) fail('IDEMPOTENCY_CONFLICT',409);
    return prior.payload;
   }
   const head=install&&this.repository.r1?null:await this.#head(db,q.scope,{lock:publish,expected:p.snapshotId});
   await this.#stillCurrent(db,row);
   if (p.transfer) {
    const transferId=packageMediaReceiptKey(actor,p.operationId),closed=await receipt(db,transferId);
    if (q.transferReceiptId!==transferId || closed?.fingerprint!==p.transfer.manifestHash || !same(closed.payload,
     {receiptId:transferId,operationId:p.operationId,manifestHash:p.transfer.manifestHash,direction:p.direction,files:p.missing.length,verified:true})) {
     fail('V2_TRANSFER_RECEIPT_REQUIRED',409);
    }
   } else if (q.transferReceiptId!==null) fail('V2_TRANSFER_RECEIPT_UNEXPECTED',422);
   if (install) {
    for (const file of p.meta.files) {
     await this.#assertPlanBinding(db,p,file);
    }
    const wanted={pin:p.pin,files:p.meta.files,atomicCommit:true};
    if (!same(wanted,q.localCommit)) fail('V2_LOCAL_COMMIT_MISMATCH',409);
    if (p.course) await this.#assertPreviousSteps(db,actor,p.course);
   } else {
    // Receipts attest the entire closure, including all-reuse and each already present object.
    const files=p.meta.files;
    for (let i=0;i<files.length;i+=4) {
     await Promise.all(files.slice(i,i+4).map(file=>this.#available(db,p.scope,file,{checkStorage:true})));
    }
   }
   let publicationHead,cascadeResult;
   if (publish) {
    const ready=await receipt(db,'v2-prepare:'+digest([owner(actor),p.operationId]));
    if (!ready || ready.payload?.planHash!==q.planHash || ready.payload.transferReceiptId!==q.transferReceiptId) fail('V2_PREPARATION_REQUIRED',409);
    if ((head?.catalogRevision??0)!==q.expectedRevision) fail('REVISION_CONFLICT',409);
    if(cascade){
     if(head?.snapshotId!==q.expectedSnapshotId)fail('V2_HEAD_CHANGED',409);
     await this.repository.assertCatalogProjectionWriter(db);
     cascadeResult=await this.#reconstructCascade(db,actor,row,head);
     if(cascadeResult.preview.cascadeHash!==q.cascadeHash)fail('V2_CASCADE_CHANGED',409);
     await this.#stageMeta(db,p);
     for(const entry of cascadeResult.courses)await this.assertCoursePins(db,cascadeResult.next,entry);
     publicationHead=await this.repository.commitCatalogMutation(db,cascadeResult.next,head,cascadeResult.options);
     if(!same(publicationHead,cascadeResult.predicted))fail('V2_CASCADE_CHANGED',409);
    }else publicationHead=await this.#publish(db,p,head,actor);
   }
   const payload={source:'authoritative-sql',status:install?'INSTALLED':publish?'PUBLISHED':'VERIFIED',receiptId:key,
    operationId:p.operationId,planHash:q.planHash,pin:p.pin,transferReceiptId:q.transferReceiptId,
    ...(publish?{head:publicationHead}:install?{localEvidence:'client-reported-atomic-commit'}:{})};
   if(publish&&p.projectionEditorial){
    const companion=await this.repository.readCatalogProjectionCompanion(db,publicationHead);
    if(!companion)fail('PROJECTION_COMPANION_REQUIRED',409);
    if(cascadeResult&&!same(companion.head,cascadeResult.projectionHead))fail('V2_CASCADE_CHANGED',409);
    // Retain exact editorial/cover provenance independently of transient plan
    // lifecycle, in the existing immutable publication receipt.
    Object.assign(payload,{projectionHead:companion.head,projectionEditorial:p.projectionEditorial});
   }
   if(cascadeResult)Object.assign(payload,{cascadeHash:q.cascadeHash,
    cascade:{baseHead:head,affected:cascadeResult.preview.affected}});
   if (install && p.course) {
    const {previous,...current}=p.course,installation=installedKey(actor,current);
    await db.query('INSERT INTO p22_stage26.receipts VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[installation,digest(current),payload]);
   }
   await insertReceipt(db,key,digest(q),payload);
   if (publish) await recordProgramRelease(this.repository,db,actor,p.pin,p.meta);
   if (install) await recordProgramInstall(this.repository,db,actor,payload,{pin:p.pin});
   return payload;
  });
 }
 #publicationItem(p,old){
  const pin=p.pin,metadata=metadataProjection(old),{metadataRevisionId,...rest}=metadata;
  const item={...ref(pin),title:p.meta.title,dependencies:[],capsuleV2:{closureHash:pin.closureHash,roots:p.meta.roots}};
  if(metadataRevisionId!==undefined)Object.assign(item,rest,{metadataRevisionId:metadataRevision(p.scope,item,rest)});
  return item;
 }
 async #stageMeta(db,p){
  const pin=p.pin;
  await db.query(`INSERT INTO p22_stage26.v2_meta VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
   [p.scope,pin.contentId,pin.revisionId,pin.sha256,pin.closureHash,p.meta]);
  for (const file of p.meta.files) await db.query(`INSERT INTO p22_stage26.v2_blob_refs VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
   [p.scope,pin.contentId,pin.revisionId,file.sha256,file.byteLength]);
  await this.#meta(db,p.scope,pin);
 }
 async #cascadePreview(claims,q){
  if(!fields(q,'scope','operationId','planHash','expectedSnapshotId','expectedRevision')||
     !v2Operation(q.operationId)||!sha(q.planHash)||!revisionId(q.expectedSnapshotId)||
     !Number.isSafeInteger(q.expectedRevision)||q.expectedRevision<1)fail('V2_CASCADE_INVALID',422);
  return this.repository.transaction(async db=>{
   const actor=await this.#actor(db,claims,true);
   const row=await this.#load(db,actor,q.operationId);
   if(row.plan_hash!==q.planHash||row.payload.scope!==q.scope)fail('V2_PLAN_MISMATCH',409);
   const head=await this.#head(db,q.scope,{lock:true,expected:q.expectedSnapshotId});
   if(!head||head.catalogRevision!==q.expectedRevision)fail('REVISION_CONFLICT',409);
   await this.#stillCurrent(db,row);
   return (await this.#reconstructCascade(db,actor,row,head)).preview;
  });
 }
 // Read-only reconstruction shared by preview and the protected publish.
 // Only canonical program -> exact course edges are currently reconstructible
 // across catalog entries. Any other affected capsule stops the entire effect.
 async #reconstructCascade(db,actor,row,head){
  const p=row.payload,source=p.projectionEditorial;
  if(!this.repository.r1||actor.product!=='MASTER'||!publisher(actor.role)||
     p.direction!=='upload'||!source||!head||p.snapshotId!==head.snapshotId)
   fail('V2_CASCADE_AUTHORITY_REQUIRED',403);
  const current=await this.repository.readCatalogProjectionCompanion(db,head);
  if(!current||current.head.snapshotId!==source.expectedProjectionId)fail('PROJECTION_BASE_CHANGED',409);
  const transferReceiptId=p.transfer?packageMediaReceiptKey(actor,p.operationId):null;
  if(p.transfer){
   const closed=await receipt(db,transferReceiptId);
   if(closed?.fingerprint!==p.transfer.manifestHash||!same(closed.payload,
    {receiptId:transferReceiptId,operationId:p.operationId,manifestHash:p.transfer.manifestHash,
     direction:'upload',files:p.missing.length,verified:true}))fail('V2_TRANSFER_RECEIPT_REQUIRED',409);
  }
  const prepareKey='v2-prepare:'+digest([owner(actor),p.operationId]);
  const ready=await receipt(db,prepareKey);
  const prepareBody={scope:p.scope,operationId:p.operationId,planHash:row.plan_hash,transferReceiptId};
  if(!ready||ready.fingerprint!==digest(prepareBody)||!same(ready.payload,
   {source:'authoritative-sql',status:'VERIFIED',receiptId:prepareKey,
    operationId:p.operationId,planHash:row.plan_hash,pin:p.pin,transferReceiptId}))
   fail('V2_PREPARATION_REQUIRED',409);
  const snapshot=await this.#snapshot(db,head),old=snapshot.items.find(i=>i.contentId===p.pin.contentId);
  if(!old?.capsuleV2||old.revisionId===p.pin.revisionId)fail('V2_ACTIVE_DEPENDENT',409);
  const oldPin={...ref(old),closureHash:old.capsuleV2.closureHash};
  const oldMeta=await this.#meta(db,p.scope,oldPin);
  const verified=inspectMeta(p.scope,p.pin.contentId,{title:p.meta.title,manifest:p.meta.manifest,files:p.meta.files});
  if(!same(verified.pin,p.pin)||!same(verified.payload,p.meta))fail('V2_PLAN_INTEGRITY',409);
  const affected=cascadeAffectedRoots(current.snapshot,p.pin.contentId,
   capsuleProjectionFacts(oldMeta.manifest,oldMeta.files),capsuleProjectionFacts(p.meta.manifest,p.meta.files));
  const replacement=this.#publicationItem(p,old);
  const {items,courses,carriedCourses}=rebuildCascadeCourses(snapshot,old,replacement,affected,head.catalogRevision+1);
  const next={...snapshot,catalogRevision:head.catalogRevision+1,
   createdAt:new Date(this.repository.clock()*1000).toISOString(),items};
  validateSnapshot(next);
  parseProjectionEditorial(source.editorial);
  const verifiedCovers=await this.repository.projectionEditorialCovers(db,actor,source.editorial);
  const facts=await this.repository.catalogProjectionSources(db,next,{cardModels:true,preparedMeta:p.meta});
  const cards=qualifiedProjectionSource(snapshot,next,facts,current.snapshot,source.editorial,
   current.snapshot.categories,verifiedCovers,carriedCourses);
  const nextHash=digest(next),predicted={scope:next.scope,catalogRevision:next.catalogRevision,
   snapshotId:'sha256-'+nextHash,snapshotHash:nextHash,schemaVersion:1,createdAt:next.createdAt};
  const companion=buildCatalogProjectionV2(predicted,next,facts,cards);
  await this.repository.assertProjectionRegisteredMedia(db,companion.snapshot.files);
  // Current and candidate canonical package pins plus all registered
  // descriptors, not invented course/model ROOT keys.
  const priorFacts=await this.repository.catalogProjectionSources(db,snapshot);
  await this.repository.assertProjectionPublicationPins(db,snapshot,head,current.head,priorFacts,
   {coverFiles:current.snapshot.files.filter(f=>f.mime.startsWith('image/'))});
  await this.repository.assertProjectionPublicationPins(db,next,head,companion.head,facts,cards);
  const files=new Map(p.meta.files.map(f=>[f.sha256,f]));
  for(const course of courses)for(const step of course.course.programs){
   const meta=step.pin.contentId===p.pin.contentId?p.meta:await this.#meta(db,p.scope,step.pin);
   for(const f of meta.files){
    if(files.has(f.sha256)&&!same(files.get(f.sha256),f))fail('V2_BLOB_DESCRIPTOR_CONFLICT',409);
    files.set(f.sha256,f);
   }
  }
  const required=[...files.values()];
  for(let i=0;i<required.length;i+=4)
   await Promise.all(required.slice(i,i+4).map(f=>this.#available(db,p.scope,f,{checkStorage:true})));
  const affectedPins=affected.map(i=>{
   const target=facts.items.find(x=>x.contentId===i.contentId);
   if(!target)fail('V2_ACTIVE_DEPENDENT',409);
   return {type:i.node.type,logicalId:i.node.logicalId,oldPin:i.node,newPin:target.node};
  });
  const preview={source:'authoritative-sql',baseHead:head,replacementPin:p.pin,affected:affectedPins};
  // Time is not an editorial input. Bind the complete canonical item and
  // projection content, prior exact companion, actor and immutable plan.
  const cascadeHash=digest({preview,planHash:row.plan_hash,actor:owner(actor),
   projectionId:current.head.snapshotId,items:next.items,nodes:companion.snapshot.nodes,
   files:companion.snapshot.files,categories:companion.snapshot.categories,
   vitrineConfig:companion.snapshot.vitrineConfig,configRevision:companion.snapshot.configRevision});
  return {preview:{...preview,cascadeHash},next,courses,predicted,projectionHead:companion.head,options:{
   editorial:source.editorial,expectedProjectionId:source.expectedProjectionId,verifiedCovers,carriedCourses}};
 }
 async #publish(db,p,head,actor) {
  const snapshot=await this.#snapshot(db,head),old=snapshot.items.find(item=>item.contentId===p.pin.contentId);
  if (old && !old.capsuleV2) fail('V2_LEGACY_ID_IN_USE',409);
  if (old && old.revisionId===p.pin.revisionId && old.sha256===p.pin.sha256) return head;
  if (snapshot.items.some(item=>item.dependencies.some(dep=>dep.contentId===p.pin.contentId))) fail('V2_ACTIVE_DEPENDENT',409);
  if(old&&head&&this.repository.r1){
   const current=await this.repository.readCatalogProjectionCompanion(db,head);
   if(current){
    const oldMeta=await this.#meta(db,p.scope,{...ref(old),closureHash:old.capsuleV2.closureHash});
    const affected=cascadeAffectedRoots(current.snapshot,p.pin.contentId,
     capsuleProjectionFacts(oldMeta.manifest,oldMeta.files),capsuleProjectionFacts(p.meta.manifest,p.meta.files));
    if(affected.some(i=>i.contentId!==p.pin.contentId))fail('V2_ACTIVE_DEPENDENT',409);
   }
  }
  const item=this.#publicationItem(p,old);
  await this.#stageMeta(db,p);
  const next={schemaVersion:1,scope:p.scope,catalogRevision:(head?.catalogRevision??0)+1,
   createdAt:new Date(this.repository.clock()*1000).toISOString(),items:old?snapshot.items.map(x=>x===old?item:x):[...snapshot.items,item]};
  validateSnapshot(next);
  const source=p.projectionEditorial;
  if(source){
   if(!this.repository.r1||actor.product!=='MASTER')fail('PUBLISH_DENIED',403);
   await this.repository.assertCatalogProjectionWriter(db);
   const current=await this.repository.readCatalogProjectionCompanion(db,head);
   if(!current||current.head.snapshotId!==source.expectedProjectionId)fail('PROJECTION_BASE_CHANGED',409);
   parseProjectionEditorial(source.editorial);
   const verifiedCovers=await this.repository.projectionEditorialCovers(db,actor,source.editorial);
   return this.repository.commitCatalogMutation(db,next,head,{editorial:source.editorial,
    expectedProjectionId:source.expectedProjectionId,verifiedCovers});
  }
  return this.repository.commitCatalogMutation(db,next,head);
 }

 // Historical course context is reconstructed from immutable SQL snapshot
 // and exact META. Model/ course digests are not invented ROOT permission.
 async #completionSnapshot(db,snapshotId){
  const row=(await db.query('SELECT sha,payload FROM p22_stage26.snapshots WHERE id=$1 AND scope=$2',
   [snapshotId,packageScope])).rows[0];
  if(!row||row.sha!==snapshotId.slice(7)||digest(row.payload)!==row.sha||
     row.payload.scope!==packageScope||row.payload.schemaVersion!==1)fail('COMPLETION_PROOF_REQUIRED',409);
  validateSnapshot(row.payload);
  return row.payload;
 }
 async #completionCourse(db,snapshot,courseId,courseRevisionId){
  const course=snapshot.items.find(i=>i.contentId===courseId);
  if(!course||course.revisionId!==courseRevisionId||course.course?.schemaVersion!==2)
   fail('COURSE_REVISION_CHANGED',409);
  const {schemaVersion,...definition}=course.course;
  const rebuilt=courseEntry(courseId,definition,snapshot.items,snapshot.catalogRevision,{v2:true});
  if(rebuilt.sha256!==course.sha256||!same(rebuilt.dependencies,course.dependencies))
   fail('COMPLETION_PROOF_REQUIRED',409);
  return course;
 }
 async #completionPin(db,snapshot,snapshotId,step){
  const pin=step.pin,item=snapshot.items.find(i=>i.contentId===pin.contentId);
  if(!item?.capsuleV2||!same(ref(item),ref(pin))||item.capsuleV2.closureHash!==pin.closureHash||
     item.capsuleV2.roots?.length!==1||item.capsuleV2.roots[0].type!=='template'||
     item.capsuleV2.roots[0].logicalId!==step.programId)fail('COMPLETION_PROOF_REQUIRED',409);
  const meta=await this.#meta(db,snapshot.scope,pin);
  const checked=inspectMeta(snapshot.scope,pin.contentId,{title:meta.title,manifest:meta.manifest,files:meta.files});
  if(!same(checked.pin,pin)||!same(checked.payload,meta))fail('COMPLETION_PROOF_REQUIRED',409);
  return {meta,pins:{snapshotId,rootHash:pin.sha256,files:meta.files.map(f=>f.sha256)}};
 }
 async #completionContext(db,q){
  const snapshot=await this.#completionSnapshot(db,q.baseSnapshotId);
  const course=await this.#completionCourse(db,snapshot,q.courseId,q.courseRevisionId);
  const index=course.course.programs.findIndex(s=>s.stepId===q.stepId);
  const step=course.course.programs[index];
  if(!step||step.programId!==q.programId||!same(step.pin,q.programPin))fail('COMPLETION_PROOF_REQUIRED',409);
  const {meta,pins}=await this.#completionPin(db,snapshot,q.baseSnapshotId,step);
  const context=courseKey(course,step.stepId,step.pin);
  const planContext={...context,previous:course.course.programs.slice(0,index).map(s=>courseKey(course,s.stepId,s.pin))};
  return {meta,pins,context,planContext};
 }
 async #admitCompletion(db,actor,q){
  const context=await this.#completionContext(db,q);
  const saved=await readCompletionOrigin(db,actor.uid,q.runId);
  const response=result=>({source:'authoritative-sql',originRef:result.originRef,runId:q.runId,
   contextDigest:q.contextDigest,admittedAt:result.origin.admittedAt,status:'ADMITTED'});
  if(saved){
   if(saved.origin.baseSnapshotId!==q.baseSnapshotId||!completionOriginMatches(saved.origin,q))
    fail('COMPLETION_RECEIPT_CONFLICT',409);
   await this.repository.r1.completionOrigin(db,actor,saved.origin,context.pins);
   return response(saved);
  }
  const installed=await receipt(db,q.installReceiptId);
  const p0=installed?.payload,op=p0?.operationId;
  if(!v2Operation(op)||q.installReceiptId!=='v2-install:'+digest([installOwner(actor),op]))
   fail('COMPLETION_PROOF_REQUIRED',409);
  const row=await this.#load(db,actor,op),p=row.payload;
  const bound=await this.repository.r1.assertDownload(db,actor,op,{planHash:row.plan_hash});
  if(row.cancelled||p.direction!=='download'||p.scope!==q.scope||p.snapshotId!==q.baseSnapshotId||
     bound.snapshotId!==q.baseSnapshotId||!same(p.pin,q.programPin)||!same(p.meta,context.meta)||
     !same(p.course,context.planContext))fail('COMPLETION_PROOF_REQUIRED',409);
  const transferReceiptId=p.transfer?packageMediaReceiptKey(actor,op):null;
  if(p.transfer){
   const closed=await receipt(db,transferReceiptId);
   if(closed?.fingerprint!==p.transfer.manifestHash||!same(closed.payload,
    {receiptId:transferReceiptId,operationId:op,manifestHash:p.transfer.manifestHash,
     direction:'download',files:p.missing.length,verified:true}))fail('COMPLETION_PROOF_REQUIRED',409);
  }
  const expected={source:'authoritative-sql',status:'INSTALLED',receiptId:q.installReceiptId,
   operationId:op,planHash:row.plan_hash,pin:p.pin,transferReceiptId,localEvidence:'client-reported-atomic-commit'};
  const installBody={scope:p.scope,operationId:op,planHash:row.plan_hash,transferReceiptId,
   localCommit:{pin:p.pin,files:p.meta.files,atomicCommit:true}};
  if(!same(p0,expected)||installed.fingerprint!==digest(installBody))fail('COMPLETION_PROOF_REQUIRED',409);
  const courseInstalled=await receipt(db,installedKey(actor,context.context));
  if(!courseInstalled||courseInstalled.fingerprint!==digest(context.context)||
     !same(courseInstalled.payload,p0))fail('COMPLETION_PROOF_REQUIRED',409);
  const binding=(await db.query('SELECT * FROM p22_stage26.iam_download_bindings WHERE (uid,iid,operation_id)=($1,$2,$3) FOR SHARE',
   keyOf(actor,op))).rows[0];
  if(!binding||binding.snapshot_id!==q.baseSnapshotId||binding.plan_operation_id!==op||
     binding.plan_hash!==row.plan_hash||binding.manifest_hash!==bound.manifestHash)
   fail('COMPLETION_PROOF_REQUIRED',409);
  const origin={schemaVersion:1,uid:actor.uid,iid:actor.iid,product:actor.product,
   trustRevision:Number(binding.trust_revision),userGeneration:Number(binding.user_generation),
   installationGeneration:Number(binding.installation_generation),keyVersion:Number(binding.key_version),
   scope:q.scope,baseSnapshotId:q.baseSnapshotId,courseId:q.courseId,courseRevisionId:q.courseRevisionId,
   stepId:q.stepId,programId:q.programId,programPin:q.programPin,operationId:op,planHash:row.plan_hash,
   installReceiptId:q.installReceiptId,runId:q.runId,contextDigest:q.contextDigest,
   admittedAt:this.repository.clock()*1000};
  await this.repository.r1.completionOrigin(db,actor,origin,context.pins);
  return response(await insertCompletionOrigin(db,origin));
 }
 async completion(claims,action,body){
  const q=completionRequest(action,body);
  return this.repository.transaction(async db=>{
   const actor=await this.#actor(db,claims,false);
   if(actor.product!=='CLIENT'||actor.role!=='CLIENT'||!this.repository.r1||
      typeof this.repository.r1.completionOrigin!=='function'||
      typeof this.repository.r1.completionRead!=='function')fail('COMPLETION_AUTHORITY_REQUIRED',403);
   if(action==='admit')return this.#admitCompletion(db,actor,q);
   if(action==='ingest'){
    const saved=await readCompletionOrigin(db,actor.uid,q.runId);
    if(!saved||!completionOriginMatches(saved.origin,q))fail('COMPLETION_PROOF_REQUIRED',409);
    const context=await this.#completionContext(db,saved.origin);
    // Current security/deny only; no cancelled plan lookup or rebind.
    await this.repository.r1.completionOrigin(db,actor,saved.origin,context.pins);
    return commitCompletion(db,saved.origin,q,this.repository.clock()*1000);
   }
   const head=await this.#head(db,q.scope,{lock:true});
   if(!head)fail('HEAD_UNAVAILABLE',404);
   const snapshot=await this.#snapshot(db,head);
   const course=await this.#completionCourse(db,snapshot,q.courseId,q.courseRevisionId);
   const pins=[];
   for(const step of course.course.programs)
    pins.push((await this.#completionPin(db,snapshot,head.snapshotId,step)).pins);
   await this.repository.r1.completionRead(db,actor,pins);
   const priorProgramOrders=await readCourseLineage(db,head,course);
   return readCompletionFacts(db,{uid:actor.uid,courseId:q.courseId,courseRevisionId:q.courseRevisionId,
    programs:course.course.programs,priorProgramOrders});
  });
 }
 async courseStatus(db,actor,head,entry) {
  const installations=[];
  for (const step of entry.course.programs) {
   const installed=await receipt(db,installedKey(actor,courseKey(entry,step.stepId,step.pin)));
   installations.push({stepId:step.stepId,receipt:installed?.payload??null});
  }
  return {source:'authoritative-sql',head,entry,installations,
   nextInstallationStepId:installations.find(step=>!step.receipt)?.stepId??null};
 }
 async assertCoursePins(db,snapshot,entry) {
  const unique=new Map();
  for (const {pin,programId} of entry.course.programs) {
   const item=snapshot.items.find(item=>item.contentId===pin.contentId);
   if (!item?.capsuleV2 || item.revisionId!==pin.revisionId || item.sha256!==pin.sha256 ||
       item.capsuleV2.closureHash!==pin.closureHash || item.capsuleV2.roots?.[0]?.logicalId!==programId) fail('COURSE_PROGRAM_NOT_CURRENT',409);
   const meta=await this.#meta(db,snapshot.scope,pin);
   for (const file of meta.files) unique.set(file.sha256,file);
  }
  const files=[...unique.values()];
  for (let i=0;i<files.length;i+=4) await Promise.all(files.slice(i,i+4).map(file=>this.#available(db,snapshot.scope,file,{checkStorage:true})));
 }
 async handle(claims,action,q) {
  if (q.scope!==packageScope) fail('SCOPE_DENIED',403);
  try {
   if (['upload-plan','download-plan','course-admit'].includes(action)) return await this.#plan(claims,q,action==='upload-plan'?'upload':'download',action==='course-admit');
   if(action==='cascade-preview')return await this.#cascadePreview(claims,q);
   if(action==='child-admit')return await this.#childAdmit(claims,q);
   return await this.#finish(claims,q,action);
  } catch (error) {if (serial(error)) fail('V2_CONCURRENT_WRITE',409);throw error;}
 }
}
