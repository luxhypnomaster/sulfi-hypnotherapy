import {randomUUID} from 'node:crypto';
import {digest} from '../core/contracts.mjs';
import {declaredCapsuleRoots} from '../core/capsule_models.mjs';
import {inspectCapsuleStream} from '../core/capsule_zip.mjs';
import {fields,same} from '../core/capsule_meta_v2.mjs';
import {identifier,packageScope} from '../core/package_manifest.mjs';
import {checkSession,fail} from '../core/security.mjs';
import {binding,capsuleDescriptor,capsulePin} from './capsule_proof.mjs';

const keyOf=pin=>'capsule-v2-current:'+digest(pin);
const receipt=async(db,key)=>(await db.query('SELECT fingerprint,payload FROM p22_stage26.receipts WHERE key=$1',[key])).rows[0];
const jobArgs=(actor,q)=>[actor.uid,actor.iid,q.requestId];
const sameCapsule=(a,b)=>a?.mime===b?.mime && a?.revisionId===b?.revisionId && a?.sha256===b?.sha256 &&
 a?.byteLength===b?.byteLength && same(a?.capsuleRoots??null,b?.capsuleRoots??null);

export class CapsuleJobs {
 constructor(repository,store) { Object.assign(this,{repository,store}); }

 async #actor(db,claims) {
  const actor=await this.repository.lockedSession(claims.sid,db);
  checkSession(actor,claims,this.repository.clock());
  if (!['OWNER','ADMIN'].includes(actor.role)) fail('PUBLISH_DENIED',403);
  return actor;
 }
 async #source(db,actor,q,pin) {
  if (q.operationId!==null) {
   const source=await binding(db,actor,q.operationId,pin);
   if (source.roleVersion!==actor.roleVersion || source.installationGeneration!==actor.installationGeneration) {
    fail('PACKAGE_REVOKED',403);
   }
   return {locator:source.driveFileId,upload:source};
  }
  // Old archives may have preceded durable admission. Only a published, exact legacy pin can backfill.
  const head=(await db.query('SELECT payload FROM p22_stage26.heads WHERE scope=$1',[pin.scope])).rows[0]?.payload;
  const item=head && (await this.repository.catalogSnapshot(db,head)).items.find(x=>x.contentId===pin.catalogItemId);
  if (!sameCapsule(item,q.item)) fail('CAPSULE_BACKFILL_NOT_CURRENT',409);
  return {locator:await this.#locator(db,pin),legacySnapshotId:head.snapshotId};
 }
 async #locator(db,pin) {
  const row=(await db.query(`SELECT drive_file_id FROM p22_stage26.published_media
   WHERE content_id=$1 AND revision_id=$2 AND sha256=$2 AND byte_length=$3 AND mime='application/zip'`,
  [pin.catalogItemId,pin.zipSha256,pin.byteLength])).rows[0];
  if (!row) fail('CAPSULE_UPLOAD_PROOF_REQUIRED',409);
  return row.drive_file_id;
 }
 async #load(db,id) {
  return (await db.query(`SELECT * FROM p22_stage26.capsule_proof_jobs
   WHERE uid=$1 AND iid=$2 AND request_id=$3 FOR UPDATE`,id)).rows[0];
 }
 #authorizeJob(row,actor) {
  if (!row) fail('CAPSULE_JOB_NOT_FOUND',404);
  if (Number(row.role_version)!==actor.roleVersion || Number(row.installation_generation)!==actor.installationGeneration) {
   fail('CAPSULE_JOB_REVOKED',403);
  }
 }
 #view(row) {
  const expired=row.state==='running' && Number(row.lease_until)<=this.repository.clock();
  return {requestId:row.request_id,state:expired?'retry':row.state,attempts:row.attempts,
   proof:row.result??null,error:expired?'CAPSULE_JOB_INTERRUPTED':row.error??null};
 }
 async #prior(db,pin,roots) {
  const link=await receipt(db,keyOf(pin));
  if (!link) return null;
  const row=await receipt(db,link.payload.proofId);
  if (link.fingerprint!==digest(link.payload) || !row || row.fingerprint!==digest(row.payload) ||
      row.payload.proof.proofId!==link.payload.proofId || !same(row.payload.pin,pin) ||
      (roots && !same(row.payload.proof.roots,roots))) fail('CAPSULE_PROOF_INTEGRITY');
  return row.payload;
 }
 async handle(claims,action,q) {
  const submitting=action==='submit';
  if (!identifier(q?.requestId) || (submitting ? !fields(q,'requestId','scope','operationId','item') ||
    !(q.operationId===null || identifier(q.operationId)) : !fields(q,'requestId'))) fail('CAPSULE_JOB_INVALID',422);
  try {
   if (action==='run') return await this.#run(claims,q);
   return await this.repository.transaction(async db=>{
    const actor=await this.#actor(db,claims),id=jobArgs(actor,q);
    if (submitting) {
     const pin=capsulePin(q.scope,q.item);
     if (q.item.capsuleRoots!==undefined) declaredCapsuleRoots(q.item.capsuleRoots);
     if (q.operationId!==null && !q.item.capsuleRoots) fail('CAPSULE_ROOTS_REQUIRED',422);
     const fingerprint=digest(q);
     await this.#source(db,actor,q,pin);
     await db.query(`INSERT INTO p22_stage26.capsule_proof_jobs
      (uid,iid,request_id,fingerprint,request,role_version,installation_generation,state)
      VALUES ($1,$2,$3,$4,$5,$6,$7,'pending') ON CONFLICT DO NOTHING`,
     [...id,fingerprint,q,actor.roleVersion,actor.installationGeneration]);
    }
    const row=await this.#load(db,id);
    this.#authorizeJob(row,actor);
    if (submitting && row.fingerprint!==digest(q)) fail('IDEMPOTENCY_CONFLICT',409);
    return this.#view(row);
   });
  } catch (error) {
   if (['40001','23505','40P01'].includes(error.code)) fail('CAPSULE_JOB_CONCURRENT',409);
   throw error;
  }
 }
 async #run(claims,q) {
  const reserved=await this.repository.transaction(async db=>{
   const actor=await this.#actor(db,claims),id=jobArgs(actor,q),row=await this.#load(db,id);
   this.#authorizeJob(row,actor);
   const initial=this.#view(row);
   if (!['pending','retry'].includes(initial.state)) return {initial};
   // Bound outstanding decompression across workers. An expired lease can be reclaimed after a process crash.
   await db.query(`UPDATE p22_stage26.capsule_proof_jobs SET state='retry',lease_id=NULL,lease_until=0,error='CAPSULE_JOB_INTERRUPTED'
    WHERE state='running' AND lease_until<=$1`,[this.repository.clock()]);
   const running=(await db.query(`SELECT 1 FROM p22_stage26.capsule_proof_jobs
    WHERE state='running' AND lease_until>$1 LIMIT 1`,[this.repository.clock()])).rows[0];
   if (running) fail('CAPSULE_WORKER_BUSY',409);
   const request=row.request,pin=capsulePin(request.scope,request.item),lease=randomUUID();
   const source=await this.#source(db,actor,request,pin);
   await db.query(`UPDATE p22_stage26.capsule_proof_jobs SET state='running',lease_id=$4,
     lease_until=$5,attempts=attempts+1,error=NULL WHERE uid=$1 AND iid=$2 AND request_id=$3`,
    [...id,lease,this.repository.clock()+180]);
   return {id,request,pin,lease,source};
  });
  if (reserved.initial) return reserved.initial;
  const {id,request,pin,lease,source}=reserved,descriptor=capsuleDescriptor(pin);
  let result,version,errorCode,temporary;
  try {
   const store=await this.store();
   const signal=AbortSignal.timeout(120000);
   const opened=await store.openCapsuleObject(source.locator,descriptor,{signal});
   version=opened.version;
   if (!/^[1-9][0-9]{0,19}$/.test(version??'')) fail('CAPSULE_STORAGE_VERSION_INVALID');
   result=await inspectCapsuleStream(opened.stream,descriptor,{signal});
   if (request.item.capsuleRoots && !same(declaredCapsuleRoots(request.item.capsuleRoots),result.roots)) fail('CAPSULE_ROOTS_MISMATCH',422);
   if (await store.capsuleObjectVersion(source.locator,descriptor)!==version) fail('CAPSULE_STORAGE_BINDING_CHANGED',409);
  } catch (error) {
   temporary=error.status!==422;
   errorCode=/^[A-Z_]{3,70}$/.test(error.code??'')?error.code:'CAPSULE_READ_RETRY';
  }
  return this.repository.transaction(async db=>{
   const actor=await this.#actor(db,claims),row=await this.#load(db,id);
   this.#authorizeJob(row,actor);
   if (row.lease_id!==lease || Number(row.lease_until)<=this.repository.clock()) fail('CAPSULE_JOB_LEASE_LOST',409);
   let proof=null;
   if (!errorCode) {
    const current=await this.#source(db,actor,request,pin);
    if (!same(current,source)) fail('CAPSULE_STORAGE_BINDING_CHANGED',409);
    const proofId='capsule-v2-proof:'+digest([pin,source,version,result]);
    proof={proofId,...pin,...result,transferReceiptId:source.upload?.uploadReceiptId??null,
     verifiedAt:new Date(this.repository.clock()*1000).toISOString()};
    const record={proof,pin,source,version};
    await db.query('INSERT INTO p22_stage26.receipts VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[proofId,digest(record),record]);
    proof=(await receipt(db,proofId)).payload.proof;
    const link={proofId};
    await db.query(`INSERT INTO p22_stage26.receipts VALUES($1,$2,$3)
     ON CONFLICT(key) DO UPDATE SET fingerprint=excluded.fingerprint,payload=excluded.payload`,[keyOf(pin),digest(link),link]);
   }
   await db.query(`UPDATE p22_stage26.capsule_proof_jobs SET state=$4,result=$5,error=$6,lease_id=NULL,lease_until=0
    WHERE uid=$1 AND iid=$2 AND request_id=$3`,[...id,errorCode?(temporary?'retry':'rejected'):'verified',proof,errorCode??null]);
   return this.#view(await this.#load(db,id));
  });
 }

 async assertArchivePins(db,scope,items) {
  // One bounded wave of metadata requests at a time. No ZIP body is read in a publish transaction.
  for (let i=0;i<items.length;i+=4) {
   const batch=[];
   for (const item of items.slice(i,i+4)) {
    const pin=capsulePin(scope,item),roots=declaredCapsuleRoots(item.capsuleRoots);
    const record=await this.#prior(db,pin,roots);
    if (!record) fail('CAPSULE_PROOF_REQUIRED',409);
    if (await this.#locator(db,pin)!==record.source.locator) fail('CAPSULE_STORAGE_BINDING_CHANGED',409);
    batch.push({record,pin});
   }
   const store=await this.store();
   await Promise.all(batch.map(async({record,pin})=>{
    if (await store.capsuleObjectVersion(record.source.locator,capsuleDescriptor(pin))!==record.version) {
     fail('CAPSULE_STORAGE_BINDING_CHANGED',409);
    }
   }));
  }
 }
 async assertCatalogChange(db,snapshot,previous,actor) {
  const byId=new Map(snapshot.items.map(item=>[item.contentId,item])),pending=[];
  for (const item of snapshot.items) {
   const prior=previous.get(item.contentId);
   if (item.contentId.startsWith('p22-v2-') || ((item.capsuleV2 || prior?.capsuleV2) && !same(item,prior))) {
    fail('V2_PUBLISH_REQUIRED',409);
   }
   if (prior?.mime==='application/zip' && item.mime!=='application/zip') fail('CAPSULE_FORMAT_CONFLICT',409);
   if (item.mime==='application/zip' && !sameCapsule(item,prior)) pending.push(item);
   if (!same(item.dependencies,prior?.dependencies)) {
    for (const dep of item.dependencies) pending.push(byId.get(dep.contentId));
   }
  }
  if ([...previous.values()].some(item=>item.capsuleV2 && !byId.has(item.contentId))) fail('V2_PUBLISH_REQUIRED',409);
  const checked=new Set(),archives=[];
  while (pending.length) {
   const item=pending.pop();
   if (!item || checked.has(item.contentId)) continue;
   checked.add(item.contentId);
   if (item.mime==='application/zip') archives.push(item);
   for (const dep of item.dependencies) pending.push(byId.get(dep.contentId));
  }
  await this.assertArchivePins(db,snapshot.scope,archives);
  const current=await this.repository.session(actor.sid,db);
  if (current?.revoked || current?.roleVersion!==actor.roleVersion ||
      current?.installationGeneration!==actor.installationGeneration || current.expiresAt<=this.repository.clock()) fail('SESSION_REVOKED',403);
 }
}
