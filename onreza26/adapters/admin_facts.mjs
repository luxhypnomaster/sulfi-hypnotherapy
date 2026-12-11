import {createHmac} from 'node:crypto';
import {digest,validateSnapshot} from '../core/contracts.mjs';
import {courseEntry} from '../core/course.mjs';
import {identifier} from '../core/package_manifest.mjs';
import {fail} from '../core/security.mjs';

export const dimensions=['immersion','comfort','result','overall'];
const emailPattern=/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,63}$/;
export function emailTag(key,value) {
 if(typeof value!=='string' || value.length>254 || !emailPattern.test(value.toLowerCase())) return null;
 return createHmac('sha256',key).update('p22-admin-email-v1:').update(value.toLowerCase()).digest('hex');
}
export const first=async(db,sql,params)=>(await db.query(sql,params)).rows[0];
export const nowMs=repository=>repository.clock()*1000;
export const rowMs=value=>value===undefined||value===null?null:Number(value);
export const origin='authoritative-sql';
export const iso=value=>new Date(value).toISOString();
export const isSha=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
export const dayMs=86400000;

export async function replay(db,key,body) {
 const prior=await first(db,'SELECT fingerprint,payload FROM p22_stage26.receipts WHERE key=$1',[key]);
 if(prior && prior.fingerprint!==digest(body)) fail('IDEMPOTENCY_CONFLICT',409);
 return prior?.payload;
}
export async function saveReceipt(db,key,body,result) {
 const receipt={source:origin,receiptId:key,...result};
 await db.query('INSERT INTO p22_stage26.receipts VALUES($1,$2,$3)',[key,digest(body),receipt]);
 return receipt;
}
export const operationKey=(kind,actor,id)=>kind+':'+digest([actor.uid,actor.iid,id]);
export const eventTime=(value,now)=>Number.isSafeInteger(value)&&value>0&&value<=now+120000;
export async function limit(db,uid,action,now,max,windowMs) {
 const window=Math.floor(now/windowMs)*windowMs;
 const row=await first(db,`INSERT INTO p22_stage26.admin_rate(uid,action,window_ms,attempts) VALUES($1,$2,$3,1)
  ON CONFLICT(uid,action) DO UPDATE SET window_ms=excluded.window_ms,
   attempts=CASE WHEN admin_rate.window_ms=excluded.window_ms THEN admin_rate.attempts+1 ELSE 1 END
  WHERE admin_rate.window_ms<excluded.window_ms OR (admin_rate.window_ms=excluded.window_ms AND admin_rate.attempts<$4)
  RETURNING attempts`,[uid,action,window,max]);
 if(!row) fail('ADMIN_RATE_LIMITED',429);
}

export async function recordAccount(repository,db,uid,{isNew,verified}) {
 if(!repository.adminV1) return;
 const tag=verified.iss==='https://accounts.google.com'&&repository.iamLookupKey
  ?emailTag(repository.iamLookupKey,verified.email):null;
 await db.query(`INSERT INTO p22_stage26.admin_accounts VALUES($1,$2,$3)
  ON CONFLICT(uid) DO UPDATE SET verified_email_tag=excluded.verified_email_tag
  WHERE admin_accounts.verified_email_tag IS DISTINCT FROM excluded.verified_email_tag`,
 [uid,isNew?nowMs(repository):null,tag]);
 if(isNew) await db.query('UPDATE p22_stage26.admin_account_rollups SET dirty=true WHERE issuer=$1 AND NOT dirty',[verified.iss]);
}

export async function recordTransfer(repository,db,actor,receipt) {
 if(!repository.adminV1) return;
 await db.query(`INSERT INTO p22_stage26.admin_transfer_facts VALUES($1,$2,$3,$4,$5)
  ON CONFLICT(uid,operation_id,direction) DO NOTHING`,
 [actor.uid,receipt.operationId,receipt.direction,nowMs(repository),receipt.receiptId]);
 await db.query(`UPDATE p22_stage26.admin_incidents SET resolved_ms=$2
  WHERE incident_id=$1 AND resolved_ms IS NULL`,[transferIncident(actor,receipt.operationId,receipt.direction),nowMs(repository)]);
}

const transferIncident=(actor,operationId,direction)=>digest(['transfer-v1',actor.uid,operationId,direction]);
export const transferFailureCodes=new Set(['DRIVE_AUTH_REQUIRED','DRIVE_NETWORK','DRIVE_RETRY_REQUIRED',
 'DRIVE_FILE_NOT_FOUND','DRIVE_METADATA_MISMATCH','DRIVE_PRIVATE_SCOPE','DRIVE_CHECKSUM_MISMATCH',
 'DRIVE_BEGIN_FAILED','DRIVE_WRITE_FAILED','DRIVE_RANGE_MISMATCH','DRIVE_RANGE_SIZE','PACKAGE_RANGE_INTEGRITY']);

export async function recordTransferFailure(repository,db,actor,admit,code) {
 if(!repository.adminV1||!transferFailureCodes.has(code)) return;
 const {operationId,direction}=admit;
 const received=await first(db,`SELECT 1 FROM p22_stage26.admin_transfer_facts
  WHERE (uid,operation_id,direction)=($1,$2,$3)`,[actor.uid,operationId,direction]);
 if(received) return;
 await db.query(`INSERT INTO p22_stage26.admin_incidents VALUES($1,'TRANSFER',$2,$3,$3,NULL,1)
  ON CONFLICT(incident_id) DO UPDATE SET code=excluded.code,observed_ms=excluded.observed_ms,
   attempts=admin_incidents.attempts+1 WHERE admin_incidents.resolved_ms IS NULL`,
 [transferIncident(actor,operationId,direction),code,nowMs(repository)]);
}

const exactProgram=meta=>meta?.roots?.length===1 && meta.roots[0].type==='template' &&
 identifier(meta.roots[0].logicalId)?meta.roots[0].logicalId:null;
export async function recordProgramRelease(repository,db,actor,pin,meta) {
 if(!repository.adminV1) return;
 const programId=exactProgram(meta);
 if(!programId) return;
 await db.query(`INSERT INTO p22_stage26.admin_programs(program_id,author_uid,current_epoch)
  VALUES($1,$2,'initial') ON CONFLICT(program_id) DO NOTHING`,[programId,actor.uid]);
 const program=await first(db,'SELECT author_uid,current_epoch FROM p22_stage26.admin_programs WHERE program_id=$1 FOR UPDATE',[programId]);
 // A publisher may administer a catalog slot, but may not take over a logical program's rating authority.
 if(program.author_uid!==actor.uid) return;
 const exact=[pin.contentId,pin.revisionId,programId,pin.sha256];
 const inserted=await first(db,`INSERT INTO p22_stage26.admin_program_releases VALUES($1,$2,$3,$4)
  ON CONFLICT DO NOTHING RETURNING content_id`,exact);
 if(!inserted) {
  if(!await first(db,`SELECT 1 FROM p22_stage26.admin_program_releases
   WHERE (content_id,revision_id,program_id,sha256)=($1,$2,$3,$4)`,exact)) fail('PROGRAM_RELEASE_CONFLICT',409);
  return; // A no-op publication must not move this immutable release into a new rating epoch.
 }
 await db.query(`INSERT INTO p22_stage26.admin_rating_epochs VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
 [pin.contentId,pin.revisionId,program.current_epoch,nowMs(repository)]);
}

export async function recordProgramInstall(repository,db,actor,receipt,{pin,legacyProgramId}={}) {
 if(!repository.adminV1 || actor.role!=='CLIENT') return;
 let programId=legacyProgramId;
 if(pin) {
  const release=await first(db,`SELECT r.program_id,p.author_uid FROM p22_stage26.admin_program_releases r
   JOIN p22_stage26.admin_programs p USING(program_id)
   WHERE (content_id,revision_id,sha256)=($1,$2,$3)`,[pin.contentId,pin.revisionId,pin.sha256]);
  if(!release||release.author_uid===actor.uid) return;
  programId=release.program_id;
  await db.query(`INSERT INTO p22_stage26.admin_install_releases VALUES($1,$2,$3,$4)
   ON CONFLICT DO NOTHING`,[actor.uid,pin.contentId,pin.revisionId,receipt.receiptId]);
 }
 if(!identifier(programId)) return;
 // If the author is known (including legacy delivery of a reissued program), it is never an independent install.
 const author=await first(db,'SELECT author_uid FROM p22_stage26.admin_programs WHERE program_id=$1',[programId]);
 if(author?.author_uid===actor.uid) return;
 await db.query(`INSERT INTO p22_stage26.admin_program_installs VALUES($1,$2,$3,$4)
  ON CONFLICT(uid,program_id) DO NOTHING`,[actor.uid,programId,nowMs(repository),receipt.receiptId]);
}

/** C-B A2 internal storage only. Each caller must be a qualified server-owned
 * origin/current-denial adapter in the SAME transaction as its effect. No
 * request UID, role, permission flag or restored origin grants authority.
 * Do not connect these functions to routes until that adapter is admitted. */
const completionExact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&
 Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const completionTime=v=>Number.isSafeInteger(v)&&v>0;
const completionId=v=>typeof v==='string'&&identifier(v);
const completionReceiptId=v=>typeof v==='string'&&/^[A-Za-z0-9_:-]{1,256}$/.test(v);
const completionConflict=()=>fail('COMPLETION_RECEIPT_CONFLICT',409);
const completionInvalid=()=>fail('COMPLETION_PROOF_REQUIRED',409);
const contextFields=['courseId','courseRevisionId','stepId','programId','programPin','runId','installReceiptId'];
const originFields=['schemaVersion','uid','iid','product','trustRevision','userGeneration','installationGeneration',
 'keyVersion','scope','baseSnapshotId','operationId','planHash',...contextFields,'contextDigest','admittedAt'];
const eventFields=['eventId',...contextFields,'contextDigest','completedAt','outcome'];
const eventStoredFields=['schemaVersion','uid','eventId','runId','originRef','contextDigest','courseId',
 'programId','completedAt','outcome','receipt'];
const runFields=['schemaVersion','uid','runId','originRef','contextDigest','eventId','receiptId'];
const factFields=['schemaVersion','uid','courseId','programId','firstEventId','firstRunId','originRef','receiptId','acceptedAt'];
const pick=(v,keys)=>Object.fromEntries(keys.map(k=>[k,v[k]]));
const completionKey=(kind,parts)=>kind+':'+digest(parts);
const originKey=(uid,runId)=>completionKey('completion-origin',[uid,runId]);
const eventKey=(uid,eventId)=>completionKey('completion',[uid,eventId]);
const runKey=(uid,runId)=>completionKey('completion-run',[uid,runId]);
const factKey=(uid,courseId,programId)=>completionKey('completion-fact',[uid,courseId,programId]);
const originFingerprint=p=>digest(pick(p,originFields.filter(k=>k!=='admittedAt')));
const runFingerprint=p=>digest(pick(p,runFields.filter(k=>k!=='schemaVersion')));
function checkCompletionContext(p){
 if(![p.courseId,p.stepId,p.programId,p.runId].every(completionId)||!isSha(p.courseRevisionId)||
    !completionReceiptId(p.installReceiptId)||!completionExact(p.programPin,['contentId','revisionId','sha256','closureHash'])||
    !completionId(p.programPin.contentId)||![p.programPin.revisionId,p.programPin.sha256,p.programPin.closureHash].every(isSha)||
    !isSha(p.contextDigest)||digest(pick(p,contextFields))!==p.contextDigest)completionInvalid();
}
function checkOrigin(p){
 if(!completionExact(p,originFields)||p.schemaVersion!==1||
    ![p.uid,p.iid,p.operationId].every(completionId)||p.product!=='CLIENT'||p.scope!=='client:public'||
    !/^sha256-[a-f0-9]{64}$/.test(p.baseSnapshotId??'')||!isSha(p.planHash)||
    ![p.trustRevision,p.userGeneration,p.installationGeneration,p.keyVersion].every(v=>Number.isSafeInteger(v)&&v>=0)||
    !completionTime(p.admittedAt))completionInvalid();
 checkCompletionContext(p);
 return p;
}
function checkOriginRow(row){
 if(!row)completionInvalid();
 const p=checkOrigin(row.payload);
 if(row.key!==originKey(p.uid,p.runId)||row.fingerprint!==originFingerprint(p))completionConflict();
 return p;
}
function eventBody(p,o){
 return {eventId:p.eventId,...pick(o,contextFields),contextDigest:p.contextDigest,
  completedAt:p.completedAt,outcome:p.outcome};
}
function checkEventRow(row,o){
 const p=row?.payload;
 if(!completionExact(p,eventStoredFields)||p.schemaVersion!==1||
    p.uid!==o.uid||p.runId!==o.runId||p.courseId!==o.courseId||p.programId!==o.programId||
    p.contextDigest!==o.contextDigest||p.originRef!==originKey(o.uid,o.runId)||
    !completionId(p.eventId)||p.outcome!=='COMPLETED'||
    !completionExact(p.receipt,['source','receiptId','eventId','receivedAt'])||
    p.receipt.source!==origin||p.receipt.eventId!==p.eventId||
    !completionTime(p.receipt.receivedAt)||p.receipt.receivedAt<o.admittedAt||
    !eventTime(p.completedAt,p.receipt.receivedAt)||
    row.key!==eventKey(p.uid,p.eventId)||p.receipt.receiptId!==row.key||
    row.fingerprint!==digest(eventBody(p,o)))completionConflict();
 return p;
}
function runPayload(event){
 return {schemaVersion:1,uid:event.uid,runId:event.runId,originRef:event.originRef,
  contextDigest:event.contextDigest,eventId:event.eventId,receiptId:event.receipt.receiptId};
}
function checkRunRow(row,event){
 const p=row?.payload;
 if(!completionExact(p,runFields)||row.key!==runKey(event.uid,event.runId)||
    digest(p)!==digest(runPayload(event))||row.fingerprint!==runFingerprint(p))completionConflict();
 return p;
}
function checkFactRow(row){
 const p=row?.payload;
 if(!completionExact(p,factFields)||p.schemaVersion!==1||
    ![p.uid,p.courseId,p.programId,p.firstEventId,p.firstRunId].every(completionId)||
    !completionTime(p.acceptedAt)||p.originRef!==originKey(p.uid,p.firstRunId)||
    p.receiptId!==eventKey(p.uid,p.firstEventId)||row.key!==factKey(p.uid,p.courseId,p.programId)||
    row.fingerprint!==digest(p))completionConflict();
 return p;
}
function checkFirstProvenance(f,event){
 if(f.uid!==event.uid||f.courseId!==event.courseId||f.programId!==event.programId||
    f.firstRunId!==event.runId||f.firstEventId!==event.eventId||f.originRef!==event.originRef||
    f.receiptId!==event.receipt.receiptId||f.acceptedAt!==event.receipt.receivedAt)completionConflict();
}
const completionRow=(db,key,lock=false)=>first(db,
 'SELECT key,fingerprint,payload FROM p22_stage26.receipts WHERE key=$1'+(lock?' FOR UPDATE':''),[key]);
async function insertCompletionRow(db,key,fingerprint,payload){
 await db.query('INSERT INTO p22_stage26.receipts VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[key,fingerprint,payload]);
 const row=await completionRow(db,key,true);
 if(!row)completionConflict();
 return row;
}
export async function insertCompletionOrigin(db,verifiedOrigin){
 const p=checkOrigin(verifiedOrigin),key=originKey(p.uid,p.runId),fingerprint=originFingerprint(p);
 const row=await insertCompletionRow(db,key,fingerprint,p),old=checkOriginRow(row);
 if(row.fingerprint!==fingerprint)completionConflict();
 // Replay never rewrites admittedAt; caller receives stored immutable origin.
 return {originRef:key,origin:old};
}
export async function readCompletionOrigin(db,uid,runId){
 if(!completionId(uid)||!completionId(runId))completionInvalid();
 const row=await completionRow(db,originKey(uid,runId));
 return row?{originRef:row.key,origin:checkOriginRow(row)}:null;
}
async function verifyFactProvenance(db,f){
 const o=checkOriginRow(await completionRow(db,f.originRef));
 const e=checkEventRow(await completionRow(db,f.receiptId),o);
 checkRunRow(await completionRow(db,runKey(f.uid,f.firstRunId)),e);
 checkFirstProvenance(f,e);
}
export async function commitCompletion(db,verifiedOrigin,body,receivedAt){
 const p=checkOrigin(verifiedOrigin);
 if(!completionExact(body,eventFields)||!completionId(body.eventId)||
    body.outcome!=='COMPLETED'||!completionTime(receivedAt)||
    receivedAt<p.admittedAt||body.completedAt<p.admittedAt||!eventTime(body.completedAt,receivedAt))completionInvalid();
 checkCompletionContext(body);
 if(digest(pick(body,[...contextFields,'contextDigest']))!==
    digest(pick(p,[...contextFields,'contextDigest'])))completionConflict();
 const originRef=originKey(p.uid,p.runId);
 const o=checkOriginRow(await completionRow(db,originRef,true));
 if(digest(o)!==digest(p))completionConflict();
 const ek=eventKey(o.uid,body.eventId),rk=runKey(o.uid,o.runId),fk=factKey(o.uid,o.courseId,o.programId);
 const fingerprint=digest(body);
 const old=await completionRow(db,ek);
 if(old){
  if(old.fingerprint!==fingerprint)completionConflict();
  const e=checkEventRow(old,o);
  checkRunRow(await completionRow(db,rk),e);
  const f=checkFactRow(await completionRow(db,fk));
  await verifyFactProvenance(db,f);
  return e.receipt;
 }
 // Run identity cannot be rebound to a different event, including after a
 // cancelled plan. No recovery/repair of a partial fact in this path.
 if(await completionRow(db,rk))completionConflict();
 const receipt={source:origin,receiptId:ek,eventId:body.eventId,receivedAt};
 const event={schemaVersion:1,uid:o.uid,eventId:body.eventId,runId:o.runId,
  originRef,contextDigest:o.contextDigest,courseId:o.courseId,programId:o.programId,
  completedAt:body.completedAt,outcome:body.outcome,receipt};
 const inserted=await insertCompletionRow(db,ek,fingerprint,event);
 if(inserted.fingerprint!==fingerprint||digest(inserted.payload)!==digest(event))completionConflict();
 checkEventRow(inserted,o);
 const run=runPayload(event);
 checkRunRow(await insertCompletionRow(db,rk,runFingerprint(run),run),event);
 const fact={schemaVersion:1,uid:o.uid,courseId:o.courseId,programId:o.programId,
  firstEventId:body.eventId,firstRunId:o.runId,originRef,receiptId:ek,acceptedAt:receivedAt};
 const f=checkFactRow(await insertCompletionRow(db,fk,digest(fact),fact));
 // Different accepted run for the same account/course/program retains the
 // first immutable provenance; no new credit. All rows share the transaction.
 await verifyFactProvenance(db,f);
 return receipt;
}

/** Read only exact bounded fact keys; no run/notes query or installation
 * inference. The future authorized caller supplies current immutable ordered
 * course and its verified prior program-order lineage. Unknown/non-extension
 * lineage is HOLD, not a fabricated prefix. */
export async function readCompletionFacts(db,{uid,courseId,courseRevisionId,programs,priorProgramOrders}){
 if(![uid,courseId].every(completionId)||!isSha(courseRevisionId)||
    !Array.isArray(programs)||programs.length<1||programs.length>200||
    programs.some(p=>!completionId(p?.programId)||!completionId(p?.stepId)))completionInvalid();
 const ids=programs.map(p=>p.programId),unique=[...new Set(ids)];
 const keys=unique.map(programId=>factKey(uid,courseId,programId));
 const rows=(await db.query('SELECT key,fingerprint,payload FROM p22_stage26.receipts WHERE key=ANY($1::text[])',[keys])).rows;
 const found=new Set();
 for(const row of rows){
  const f=checkFactRow(row);
  if(!keys.includes(row.key)||f.uid!==uid||f.courseId!==courseId||found.has(f.programId))completionConflict();
  await verifyFactProvenance(db,f);
  found.add(f.programId);
 }
 const completedProgramIds=unique.filter(id=>found.has(id));
 const first=programs.findIndex(p=>!found.has(p.programId));
 const validLineage=Array.isArray(priorProgramOrders)&&priorProgramOrders.every(order=>
  Array.isArray(order)&&order.length<=ids.length&&order.every((id,i)=>completionId(id)&&id===ids[i]));
 const hold=!validLineage||unique.length!==ids.length||
  new Set(programs.map(p=>p.stepId)).size!==ids.length||
  first>=0&&programs.slice(first+1).some(p=>found.has(p.programId));
 return {source:origin,schemaVersion:1,courseId,courseRevisionId,completedProgramIds,
  completedCount:completedProgramIds.length,totalCount:programs.length,
  firstUncompletedStepId:hold||first<0?null:programs[first].stepId,state:hold?'HOLD':'CURRENT'};
}

/** Archive integrity only. Origins without events are allowed; all accepted
 * events, run claims and first facts must form a closed immutable graph.
 * No dependency on a live/cancelled plan, and no authority after restore. */
export function verifyCompletionReceiptRows(rows){
 const map=new Map(),kinds=new Map();
 for(const row of rows){
  const kind=typeof row.key==='string'&&row.key.split(':')[0];
  if(!['completion-origin','completion','completion-run','completion-fact'].includes(kind))continue;
  if(map.has(row.key))completionConflict();
  map.set(row.key,row);kinds.set(row.key,kind);
 }
 for(const [key,row] of map){
  const p=row.payload,kind=kinds.get(key);
  if(kind==='completion-origin'){checkOriginRow(row);continue;}
  if(kind==='completion'){
   const o=checkOriginRow(map.get(p?.originRef)),e=checkEventRow(row,o);
   checkRunRow(map.get(runKey(e.uid,e.runId)),e);
   checkFactRow(map.get(factKey(e.uid,e.courseId,e.programId)));
  }else if(kind==='completion-run'){
   const event=map.get(p?.receiptId);
   const o=checkOriginRow(map.get(event?.payload?.originRef));
   checkRunRow(row,checkEventRow(event,o));
  }else{
   const f=checkFactRow(row),o=checkOriginRow(map.get(f.originRef));
   const e=checkEventRow(map.get(f.receiptId),o);
   checkRunRow(map.get(runKey(f.uid,f.firstRunId)),e);checkFirstProvenance(f,e);
  }
 }
 return true;
}

// Route validation: account and security context are always server-owned.
export function completionRequest(action,body){
 if(action==='read'){
  if(!completionExact(body,['scope','courseId','courseRevisionId'])||
     body.scope!=='client:public'||!completionId(body.courseId)||!isSha(body.courseRevisionId))completionInvalid();
 }else{
  const keys=action==='admit'?['scope','baseSnapshotId',...contextFields,'contextDigest']:
   action==='ingest'?eventFields:null;
  if(!keys||!completionExact(body,keys))completionInvalid();
  checkCompletionContext(body);
  if(action==='admit'&&(body.scope!=='client:public'||!/^sha256-[a-f0-9]{64}$/.test(body.baseSnapshotId??'')||
     !/^v2-install:[a-f0-9]{64}$/.test(body.installReceiptId)))completionInvalid();
  if(action==='ingest'&&(!completionId(body.eventId)||body.outcome!=='COMPLETED'||!completionTime(body.completedAt)))completionInvalid();
 }
 return body;
}
export function completionOriginMatches(origin,body){
 return digest(pick(origin,[...contextFields,'contextDigest']))===
  digest(pick(body,[...contextFields,'contextDigest']));
}

// C-B residual V1. Bounded canonical history, never infer genesis from
// current HEAD alone. Missing/ambiguous history is not a publication error;
// it holds official progress. No retention/cleanup or archive authorization.
const lineageKey=(scope,courseId,revision)=>'course-lineage-v1:'+digest([scope,courseId,revision]);
const lineageLimit=512, lineageBytes=32*1024*1024;
export function courseLineageHistory(rows,head,courseId){
 if(!Array.isArray(rows)||rows.length!==head.catalogRevision||rows.length>lineageLimit)return null;
 const chain=[],seen=new Set();let absent=false,last=null;
 for(let i=0;i<rows.length;i++){
  const row=rows[i],s=row?.payload;
  if(!s||s.schemaVersion!==1||s.scope!==head.scope||row.scope!==head.scope||
     s.catalogRevision!==i+1||row.id!=='sha256-'+row.sha||digest(s)!==row.sha)return null;
  try{validateSnapshot(s);}catch{return null;}
  if(i===rows.length-1&&(row.id!==head.snapshotId||row.sha!==head.snapshotHash))return null;
  const entry=s.items.find(x=>x.contentId===courseId);
  if(!entry){if(last)absent=true;continue;}
  if(absent||entry.course?.schemaVersion!==2)return null;
  const {schemaVersion,...definition}=entry.course;
  let rebuilt;
  try{rebuilt=courseEntry(courseId,definition,s.items,i+1,{v2:true});}catch{return null;}
  if(rebuilt.sha256!==entry.sha256||digest(rebuilt.dependencies)!==digest(entry.dependencies))return null;
  if(last?.courseRevisionId===entry.revisionId){
   if(last.courseSha256!==entry.sha256||digest(last.programs)!==digest(entry.course.programs))return null;
   continue;
  }
  if(seen.has(entry.revisionId)||rebuilt.revisionId!==entry.revisionId)return null;
  const record={schemaVersion:1,scope:head.scope,courseId,courseRevisionId:entry.revisionId,
   baseSnapshotId:row.id,courseSha256:entry.sha256,
   previousCourseRevisionId:last?.courseRevisionId??null,
   previousLineageRef:last?lineageKey(head.scope,courseId,last.courseRevisionId):null,
   programs:entry.course.programs};
  seen.add(entry.revisionId);chain.push(record);last=record;
 }
 if(absent)return null;
 return chain;
}
async function loadLineageHistory(db,head,courseId){
 if(!Number.isSafeInteger(head?.catalogRevision)||head.catalogRevision<1||head.catalogRevision>lineageLimit)return null;
 // Bound both row count and serialized bytes before reading bodies. HEAD
 // lock is owned by the caller; snapshots are immutable.
 const filter="scope=$1 AND payload->>'schemaVersion'='1'";
 const size=await first(db,'SELECT count(*) AS n,coalesce(sum(octet_length(payload::text)),0) AS bytes FROM p22_stage26.snapshots WHERE '+filter,[head.scope]);
 if(Number(size?.n)!==head.catalogRevision||!Number.isSafeInteger(Number(size?.bytes))||Number(size.bytes)>lineageBytes)return null;
 const rows=(await db.query('SELECT id,scope,sha,payload FROM p22_stage26.snapshots WHERE '+filter+
  " ORDER BY (payload->>'catalogRevision')::bigint LIMIT "+(lineageLimit+1),[head.scope])).rows;
 return courseLineageHistory(rows,head,courseId);
}
async function exactLineageRow(db,p){
 const key=lineageKey(p.scope,p.courseId,p.courseRevisionId);
 const r=await completionRow(db,key);
 if(!r)return false;
 if(r.fingerprint!==digest(p)||digest(r.payload)!==digest(p))completionConflict();
 return true;
}
export async function recordCourseLineage(db,head,snapshot,previous){
 for(const course of snapshot.items.filter(x=>x.course?.schemaVersion===2)){
  const old=previous?.items.find(x=>x.contentId===course.contentId);
  if(old?.revisionId===course.revisionId)continue;
  const chain=await loadLineageHistory(db,head,course.contentId);
  if(!chain?.length||chain.at(-1).courseRevisionId!==course.revisionId)continue;
  const last=chain.at(-1);
  // No retroactive receipt creation for old revisions. Only the exact new
  // revision and a proven genesis/previous immutable lineage may be bound.
  if(last.baseSnapshotId!==head.snapshotId)continue;
  let complete=true;
  for(const record of chain.slice(0,-1))if(!await exactLineageRow(db,record)){complete=false;break;}
  if(!complete)continue;
  const key=lineageKey(last.scope,last.courseId,last.courseRevisionId);
  const saved=await insertCompletionRow(db,key,digest(last),last);
  if(saved.fingerprint!==digest(last)||digest(saved.payload)!==digest(last))completionConflict();
 }
}
export async function readCourseLineage(db,head,course){
 const chain=await loadLineageHistory(db,head,course.contentId);
 if(!chain?.length||chain.at(-1).courseRevisionId!==course.revisionId||
    chain.at(-1).courseSha256!==course.sha256||
    digest(chain.at(-1).programs)!==digest(course.course.programs))return null;
 for(const p of chain)if(!await exactLineageRow(db,p))return null;
 // Every adjacent transition must be an unchanged logical prefix. A
 // removal followed by re-addition cannot be concealed by final equality.
 for(let i=1;i<chain.length;i++){
  const before=chain[i-1].programs,after=chain[i].programs;
  if(before.length>after.length||before.some((s,j)=>s.programId!==after[j]?.programId||s.stepId!==after[j]?.stepId))return null;
 }
 return chain.slice(0,-1).map(p=>p.programs.map(s=>s.programId));
}
