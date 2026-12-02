import {createHmac} from 'node:crypto';
import {digest} from '../core/contracts.mjs';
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
