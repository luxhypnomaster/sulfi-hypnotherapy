import {checkSession,fail} from '../core/security.mjs';
import {digest} from '../core/contracts.mjs';
import {identifier,packageManifest,packageScope} from '../core/package_manifest.mjs';

const authorRoles=new Set(['OWNER','ADMIN','AUTHOR']);
const ttlSec=900;

export class PackageAdmission {
 constructor(repository) {
  this.repository=repository;
 }
 async #actor(claims,db) {
  const row=await this.repository.session(claims.sid,db);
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
 #admission(row) {
  const expiresAt=Number(row.expires_at);
  return {
   operationId:row.operation_id,direction:row.direction,manifestHash:row.manifest_hash,
   expiresAt:expiresAt*1000,
   state:row.cancelled?'cancelled':expiresAt<=this.repository.clock()?'expired':'admitted',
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
  }
 }
 async admit(claims,body) {
  const {files,bytes,fingerprint}=packageManifest(body);
  return this.repository.transaction(async db=>{
   const actor=await this.#actor(claims,db);
   if (body.direction==='upload' && !authorRoles.has(actor.role)) fail('PACKAGE_PUBLISH_DENIED',403);
   const saved=await this.#load(actor,body.operationId,db);
   if (saved) {
    this.#check(saved,actor);
    if (saved.fingerprint!==fingerprint) fail('PACKAGE_IDEMPOTENCY_CONFLICT',409);
    if (!saved.cancelled && Number(saved.expires_at)>this.repository.clock() &&
        body.direction==='download') await this.#sameHead(db,body.snapshotId);
    return {...this.#admission(saved),files,bytes};
   }
   if (body.direction==='download') await this.#published(db,body);
   const expires=this.repository.clock()+ttlSec;
   await db.query(
    'INSERT INTO p22_stage26.package_admissions (uid,iid,operation_id,role_version,installation_generation,direction,manifest_hash,fingerprint,manifest,expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
    [actor.uid,actor.iid,body.operationId,actor.roleVersion,actor.installationGeneration,body.direction,body.manifestHash,fingerprint,body,expires],
   );
   return {operationId:body.operationId,direction:body.direction,manifestHash:body.manifestHash,
    expiresAt:expires*1000,state:'admitted',files,bytes};
  });
 }
 async lookup(claims,body,{cancel=false}={}) {
  if (!body || Object.keys(body).length!==1 || !identifier(body.operationId)) {
   fail('PACKAGE_OPERATION_INVALID',422);
  }
  return this.repository.transaction(async db=>{
   const actor=await this.#actor(claims,db);
   const saved=await this.#load(actor,body.operationId,db);
   if (!saved) fail('PACKAGE_NOT_FOUND',404);
   this.#check(saved,actor);
   if (cancel && !saved.cancelled) {
    await db.query('UPDATE p22_stage26.package_admissions SET cancelled=true WHERE uid=$1 AND iid=$2 AND operation_id=$3',
     [actor.uid,actor.iid,body.operationId]);
    saved.cancelled=true;
   }
   const result=this.#admission(saved);
   if (result.state==='admitted' && saved.direction==='download') await this.#sameHead(db,saved.manifest.snapshotId);
   return result;
  });
 }
 async authorizeFile(claims,body) {
  const allowed=new Set(['operationId','contentId','revisionId','manifestHash']);
  if (!body || Object.keys(body).length!==allowed.size ||
      Object.keys(body).some(key=>!allowed.has(key)) || !identifier(body.operationId) ||
      !identifier(body.contentId) || !identifier(body.revisionId) ||
      typeof body.manifestHash!=='string' || !/^[a-f0-9]{64}$/.test(body.manifestHash)) {
   fail('PACKAGE_OPERATION_INVALID',422);
  }
  return this.repository.transaction(async db=>{
   const actor=await this.#actor(claims,db);
   const row=await this.#load(actor,body.operationId,db);
   if (!row) fail('PACKAGE_NOT_FOUND',404);
   this.#check(row,actor);
   if (row.manifest_hash!==body.manifestHash) fail('PACKAGE_IDEMPOTENCY_CONFLICT',409);
   const admission=this.#admission(row);
   if (admission.state!=='admitted') fail('PACKAGE_NOT_ACTIVE',409);
   if (row.direction==='download') await this.#sameHead(db,row.manifest.snapshotId);
   const file=row.manifest.manifest.files.find(item=>
    item.contentId===body.contentId && item.revisionId===body.revisionId);
   if (!file) fail('PACKAGE_FILE_NOT_ADMITTED',403);
   return {...admission,file};
  });
 }

}
