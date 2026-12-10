import {checkSession,fail} from '../core/security.mjs';
import {digest} from '../core/contracts.mjs';
import {identifier,packageScope} from '../core/package_manifest.mjs';

export class StagingAdmin {
 constructor(repository,{driveQuota=null}={}) {
  this.repository=repository;
  this.driveQuota=driveQuota;
 }
 async #authority(claims, db, ownerOnly=false) {
  const actor=ownerOnly ? await this.repository.lockedSession(claims.sid,db) : await this.repository.session(claims.sid,db);
  checkSession(actor,claims,this.repository.clock());
  if (actor.role!=='OWNER' && (ownerOnly || actor.role!=='ADMIN')) fail('ADMIN_SCOPE_DENIED',403);
  return actor;
 }
 async overview(claims, body) {
  if (!body || Object.keys(body).length!==0) fail('ADMIN_REQUEST_INVALID',422);
  const metrics=await this.repository.transaction(async db=>{
   await this.#authority(claims,db);
   const users=(await db.query(
    'SELECT count(*)::int AS total FROM p22_stage26.identities',
   )).rows[0];
   const blocked=(await db.query(
    'SELECT count(*)::int AS total FROM p22_stage26.installation_security WHERE blocked',
   )).rows[0];
   const outbox=(await db.query(
    "SELECT count(*)::int AS total FROM p22_stage26.outbox WHERE state='PENDING'",
   )).rows[0];
   const head=(await db.query(
    'SELECT version FROM p22_stage26.heads WHERE scope=$1',[packageScope],
   )).rows[0];
   return {
    source:'authoritative-sql',observedAt:new Date(this.repository.clock()*1000).toISOString(),
    accounts:users.total,blockedInstallations:blocked.total,pendingProjectionEvents:outbox.total,
    catalogRevision:head ? Number(head.version) : null,
   };
  });
  if (!this.driveQuota) return metrics;
  let driveQuota=null;
  try {
   const bytes=await this.driveQuota();
   driveQuota={source:'google-drive',observedAt:new Date(this.repository.clock()*1000).toISOString(),...bytes};
  } catch {
   // A storage provider error leaves the Drive observation unknown.
  }
  await this.#authority(claims,this.repository.pool);
  return {...metrics,driveQuota};
 }
 async setInstallation(claims, body) {
  const fields=new Set(['operationId','targetInstallationId','blocked','expectedGeneration']);
  if (!body || Object.keys(body).some(key=>!fields.has(key)) || !identifier(body.operationId) ||
      !identifier(body.targetInstallationId) || typeof body.blocked!=='boolean' ||
      !Number.isSafeInteger(body.expectedGeneration) || body.expectedGeneration<0) {
   fail('ADMIN_REQUEST_INVALID',422);
  }
  return this.repository.transaction(async db=>{
   const actor=await this.#authority(claims,db,true);
   const iid=body.targetInstallationId;
   if (iid===actor.iid) fail('SELF_INSTALLATION_CHANGE_DENIED',403);
   const key='installation:'+actor.uid+':'+body.operationId;
   const fingerprint=digest(body);
   const old=(await db.query(
    'SELECT fingerprint,payload FROM p22_stage26.receipts WHERE key=$1',[key],
   )).rows[0];
   if (old) {
    if (old.fingerprint!==fingerprint) fail('IDEMPOTENCY_CONFLICT',409);
    return old.payload;
   }
   const target=(await db.query(
    'SELECT iid FROM p22_stage26.installations WHERE iid=$1 FOR UPDATE',[iid],
   )).rows[0];
   if (!target) fail('INSTALLATION_NOT_FOUND',404);
   const prior=(await db.query(
    'SELECT blocked,generation FROM p22_stage26.installation_security WHERE iid=$1 FOR UPDATE',[iid],
   )).rows[0];
   const generation=Number(prior?.generation ?? 0);
   if (generation!==body.expectedGeneration) fail('INSTALLATION_GENERATION_CHANGED',409);
   const changed=(prior?.blocked ?? false)!==body.blocked;
   if (changed) {
    await db.query(
     'INSERT INTO p22_stage26.installation_security (iid,blocked,generation) VALUES ($1,$2,$3) ON CONFLICT (iid) DO UPDATE SET blocked=excluded.blocked,generation=excluded.generation',
     [iid,body.blocked,generation+1],
    );
   }
   const result={
    operationId:body.operationId,targetInstallationId:iid,blocked:body.blocked,
    generation:generation+(changed?1:0),changed,
   };
   await db.query(
    'INSERT INTO p22_stage26.receipts(key,fingerprint,payload) VALUES ($1,$2,$3)',[key,fingerprint,result],
   );
   return result;
  });
 }
}
