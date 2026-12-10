import {checkSession,fail} from '../core/security.mjs';
import {digest} from '../core/contracts.mjs';
import {identifier,packageManifest,packageMediaReceiptKey,packageScope} from '../core/package_manifest.mjs';

const authorRoles=new Set(['OWNER','ADMIN','AUTHOR']);
export const packageTtlSec=900;
export const v2Operation=value=>typeof value==='string' && value.startsWith('p22-v2-');

export class PackageAdmission {
 constructor(repository,{requireCommittedMedia=false}={}) {
  this.repository=repository;
  this.requireCommittedMedia=requireCommittedMedia;
 }
 async #actor(claims,db,{lock=false}={}) {
  const row=await (lock?this.repository.lockedSession(claims.sid,db):this.repository.session(claims.sid,db));
  checkSession(row,claims,this.repository.clock());
  return row;
 }
 async #load(actor,operationId,db) {
  const row=await db.query(
   'SELECT * FROM p22_stage26.package_admissions WHERE uid=$1 AND iid=$2 AND operation_id=$3',
   [actor.uid,actor.iid,operationId],
  );
  return row.rows[0];
 }
 #check(row,actor) {
  if (Number(row.role_version)!==actor.roleVersion ||
      Number(row.installation_generation)!==actor.installationGeneration ||
      (row.direction==='upload' && !authorRoles.has(actor.role))) fail('PACKAGE_REVOKED',403);
 }
 async #current(db,actor,row) {
  if(this.repository.r1){
   if(row.direction==='download')return this.repository.r1.assertDownload(db,actor,row.operation_id,{manifestHash:row.manifest_hash});
   return this.repository.r1.assertUpload(db,actor,row.operation_id);
  }
  this.#check(row,actor);
 }
 #admission(row) {
  const expiresAt=Number(row.expires_at);
  return {
   operationId:row.operation_id,direction:row.direction,manifestHash:row.manifest_hash,
   expiresAt:expiresAt*1000,
   state:row.cancelled?'cancelled':this.repository.r1&&row.direction==='download'?'admitted':expiresAt<=this.repository.clock()?'expired':'admitted',
   ...(this.repository.r1&&row.direction==='download'?{durable:true}:{}),
  };
 }
 async #sameHead(db,snapshotId) {
  const current=(await db.query(
   'SELECT payload FROM p22_stage26.heads WHERE scope=$1',[packageScope],
  )).rows[0]?.payload;
  if (current?.snapshotId!==snapshotId) fail('PACKAGE_SNAPSHOT_CHANGED',409);
  return current;
 }
 async #published(db,body) {
  const current=await this.#sameHead(db,body.snapshotId);
  const captured=(await db.query(
   'SELECT sha,payload FROM p22_stage26.snapshots WHERE id=$1 AND scope=$2',
   [body.snapshotId,packageScope],
  )).rows[0];
  if (!captured || digest(captured.payload)!==captured.sha ||
      captured.sha!==current.snapshotHash || body.snapshotId!=='sha256-'+captured.sha ||
      captured.payload.scope!==packageScope ||
      captured.payload.catalogRevision!==current.catalogRevision ||
      !Array.isArray(captured.payload.items)) fail('PACKAGE_SNAPSHOT_INTEGRITY');
  const key=item=>item.contentId+':'+item.revisionId;
  const entries=new Map(captured.payload.items.map(item=>[key(item),item]));
  const seen=new Set(), binaries=new Map(), queue=[body.manifest.root];
  while (queue.length) {
   const requested=queue.pop();
   if (seen.has(key(requested))) continue;
   const item=entries.get(key(requested));
   if (item?.sha256!==requested.sha256) fail('PACKAGE_FILE_NOT_PUBLISHED',403);
   if (item.course) fail('COURSE_STEP_ADMISSION_REQUIRED',409);
   if (!Array.isArray(item.dependencies)) fail('PACKAGE_SNAPSHOT_INTEGRITY');
   seen.add(key(item));
   if (item.mime!==undefined) binaries.set(key(item),item);
   queue.push(...item.dependencies);
  }
  if (binaries.size!==body.manifest.files.length) fail('PACKAGE_FILE_NOT_PUBLISHED',403);
  for (const file of body.manifest.files) {
   const published=binaries.get(key(file));
   if (published?.sha256!==file.sha256 || published.byteLength!==file.byteLength ||
       published.mime!==file.mime) fail('PACKAGE_FILE_NOT_PUBLISHED',403);
   if (this.requireCommittedMedia) {
    const row=(await db.query('SELECT 1 FROM p22_stage26.published_media WHERE content_id=$1 AND revision_id=$2 AND sha256=$3 AND byte_length=$4 AND mime=$5',
     [file.contentId,file.revisionId,file.sha256,file.byteLength,file.mime])).rows[0];
    if (!row) fail('PACKAGE_MEDIA_NOT_COMMITTED',409);
   }
  }
 }
 async admit(claims,body,{course=false}={}) {
  if (v2Operation(body?.operationId)) fail('V2_PLAN_REQUIRED',403);
  const {files,bytes,fingerprint}=packageManifest(body);
  if (body.manifest.files.some(file=>v2Operation(file.contentId))) fail('V2_PLAN_REQUIRED',403);
  if (body.renew && !this.requireCommittedMedia) fail('PACKAGE_RENEWAL_UNAVAILABLE',409);
  return this.repository.transaction(async db=>{
   const actor=await this.#actor(claims,db);
   if (body.direction==='upload' && !authorRoles.has(actor.role)) fail('PACKAGE_PUBLISH_DENIED',403);
   if (body.direction==='upload'&&this.repository.r1) await this.repository.r1.guardUpload(db,actor);
   const saved=await this.#load(actor,body.operationId,db);
   if (saved) {
    if (saved.fingerprint!==fingerprint) fail('PACKAGE_IDEMPOTENCY_CONFLICT',409);
    if(this.repository.r1&&saved.direction==='download'){
     if(!saved.cancelled)await this.#current(db,actor,saved);
     return {...this.#admission(saved),files,bytes};
    }
    await this.#current(db,actor,saved);
    const now=this.repository.clock();
    if (!saved.cancelled && body.direction==='download' &&
        (Number(saved.expires_at)>now || body.renew)) await this.#sameHead(db,body.snapshotId);
    if (body.renew && !saved.cancelled && Number(saved.expires_at)<=now) {
     await db.query('UPDATE p22_stage26.package_admissions SET expires_at=$4 WHERE uid=$1 AND iid=$2 AND operation_id=$3',
      [actor.uid,actor.iid,body.operationId,now+packageTtlSec]);
     saved.expires_at=now+packageTtlSec;
    }
    return {...this.#admission(saved),files,bytes};
   }
   if (body.operationId.startsWith('p22-course-') && !course) fail('COURSE_STEP_ADMISSION_REQUIRED',409);
   if (body.renew) fail('PACKAGE_NOT_FOUND',404);
   if (body.direction==='download') await this.#published(db,body);
   const expires=this.repository.clock()+packageTtlSec;
   await db.query(
    'INSERT INTO p22_stage26.package_admissions (uid,iid,operation_id,role_version,installation_generation,direction,manifest_hash,fingerprint,manifest,expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
    [actor.uid,actor.iid,body.operationId,actor.roleVersion,actor.installationGeneration,body.direction,body.manifestHash,fingerprint,body,expires],
   );
   if(this.repository.r1){
    if(body.direction==='download')await this.repository.r1.bindDownload(db,actor,body.operationId);
    else await this.repository.r1.bindUpload(db,actor,body.operationId);
   }
   return {operationId:body.operationId,direction:body.direction,manifestHash:body.manifestHash,
    expiresAt:expires*1000,state:'admitted',files,bytes,...(this.repository.r1&&body.direction==='download'?{durable:true}:{})};
  });
 }
 // The V2 planner resolves current authoritative META before admitting only its missing files.
 async admitV2(db,actor,body,expiresAt) {
  const {fingerprint}=packageManifest(body);
  await db.query(`INSERT INTO p22_stage26.package_admissions
   (uid,iid,operation_id,role_version,installation_generation,direction,manifest_hash,fingerprint,manifest,expires_at)
   VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,[actor.uid,actor.iid,body.operationId,actor.roleVersion,
    actor.installationGeneration,body.direction,body.manifestHash,fingerprint,body,expiresAt]);
 }
 async #checkV2(db,actor,row) {
  if (!v2Operation(row.operation_id)) return;
  if (!this.v2) fail('V2_PLAN_REQUIRED',403);
  await this.v2.validateTransfer(db,actor,row);
 }
 async lookup(claims,body,{cancel=false}={}) {
  if (!body || Object.keys(body).length!==1 || !identifier(body.operationId)) {
   fail('PACKAGE_OPERATION_INVALID',422);
  }
  return this.repository.transaction(async db=>{
   const actor=await this.#actor(claims,db);
   const saved=await this.#load(actor,body.operationId,db);
   if (!saved) fail('PACKAGE_NOT_FOUND',404);
   if(this.repository.r1&&saved.direction==='download'){
    if(!cancel&&!saved.cancelled){await this.#current(db,actor,saved);await this.#checkV2(db,actor,saved);}
   }else{
    await this.#current(db,actor,saved);
    if(!cancel)await this.#checkV2(db,actor,saved);
   }
   if (this.requireCommittedMedia) {
    const key=packageMediaReceiptKey(actor,saved.operation_id);
    const receipt=(await db.query('SELECT payload FROM p22_stage26.receipts WHERE key=$1 AND fingerprint=$2',
     [key,saved.manifest_hash])).rows[0]?.payload;
    if (receipt) return {...this.#admission(saved),state:'completed',receipt};
   }
   if (cancel && !saved.cancelled) {
    await db.query('UPDATE p22_stage26.package_admissions SET cancelled=true WHERE uid=$1 AND iid=$2 AND operation_id=$3',
     [actor.uid,actor.iid,body.operationId]);
    saved.cancelled=true;
    if(this.repository.r1&&v2Operation(saved.operation_id))await db.query('UPDATE p22_stage26.v2_plans SET cancelled=true WHERE (uid,iid,operation_id)=($1,$2,$3)',[actor.uid,actor.iid,saved.operation_id]);
   }
   const result=this.#admission(saved);
   if (result.state==='admitted' && saved.direction==='download'&&!this.repository.r1) await this.#sameHead(db,saved.manifest.snapshotId);
   return result;
  });
 }
 async withPackage(claims,{operationId,manifestHash},direction,action) {
  if (!identifier(operationId) || typeof manifestHash!=='string' || !/^[a-f0-9]{64}$/.test(manifestHash)) {
   fail('PACKAGE_OPERATION_INVALID',422);
  }
  return this.repository.transaction(async db=>{
   const actor=await this.#actor(claims,db,{lock:v2Operation(operationId)});
   const row=(await db.query(
    'SELECT * FROM p22_stage26.package_admissions WHERE uid=$1 AND iid=$2 AND operation_id=$3 FOR UPDATE',
    [actor.uid,actor.iid,operationId],
   )).rows[0];
   if (!row) fail('PACKAGE_NOT_FOUND',404);
   if (row.manifest_hash!==manifestHash) fail('PACKAGE_IDEMPOTENCY_CONFLICT',409);
   if (direction && direction!==row.direction) fail('PACKAGE_DIRECTION_DENIED',403);
   await this.#current(db,actor,row);
   const admission=this.#admission(row);
   if (admission.state!=='admitted') fail('PACKAGE_NOT_ACTIVE',409);
   await this.#checkV2(db,actor,row);
   if (row.direction==='download'&&!this.repository.r1) await this.#sameHead(db,row.manifest.snapshotId);
   return action(db,actor,admission,row.manifest.manifest.files);
  });
 }
 async withFile(claims,body,direction,action) {
  const allowed=new Set(['operationId','contentId','revisionId','manifestHash']);
  if (!body || Object.keys(body).length!==allowed.size ||
      Object.keys(body).some(key=>!allowed.has(key)) || !identifier(body.contentId) ||
      !identifier(body.revisionId)) fail('PACKAGE_OPERATION_INVALID',422);
  return this.withPackage(claims,body,direction,(db,actor,admission,files)=>{
   const file=files.find(item=>item.contentId===body.contentId && item.revisionId===body.revisionId);
   if (!file) fail('PACKAGE_FILE_NOT_ADMITTED',403);
   return action(db,actor,{...admission,file});
  });
 }
 async authorizeFile(claims,body) {
  return this.withFile(claims,body,null,(_db,_actor,file)=>file);
 }

}
