import {createHmac,timingSafeEqual} from 'node:crypto';
import {digest} from '../core/contracts.mjs';
import {fields,descriptorValid} from '../core/capsule_meta_v2.mjs';
import {identifier,packageScope} from '../core/package_manifest.mjs';
import {fail} from '../core/security.mjs';
import {dimensions,eventTime,first,isSha,limit,nowMs,operationKey,origin,replay,saveReceipt} from './admin_facts.mjs';

const targets=['programId','contentId','revisionId','ratingEpochId'];
const targetValid=q=>fields(q,...targets) && identifier(q.programId) &&
 identifier(q.contentId) && isSha(q.revisionId) && identifier(q.ratingEpochId);
const answerValid=answers=>fields(answers,...dimensions) &&
 dimensions.every(key=>answers[key]===null || Number.isInteger(answers[key])&&answers[key]>=1&&answers[key]<=5) &&
 dimensions.some(key=>answers[key]!==null);
const eventReceipt=(kind,row)=>({source:origin,receiptId:kind+':'+digest([row.uid,row.event_id]),
 eventId:row.event_id,receivedAt:Number(row.received_ms)});
const eventMatches=(row,q)=>{
 if(row.fingerprint!==digest(q)) fail('IDEMPOTENCY_CONFLICT',409);
 return row;
};
const projectionState=(n,sum)=>n===0?{state:'NO_RATINGS'}:n<5?{state:'INSUFFICIENT'}:
 {state:'VISIBLE',count:n,scoreSum:sum};
async function scales(db,programId,epochId) {
 const rows=(await db.query(`SELECT dimension,count(*)::int AS n,sum(value)::int AS sum
  FROM p22_stage26.admin_rating_votes WHERE program_id=$1 AND epoch_id=$2 GROUP BY dimension`,[programId,epochId])).rows;
 return Object.fromEntries(dimensions.map(key=>{
  const row=rows.find(v=>v.dimension===key);
  return [key,{count:row?.n??0,average:row?row.sum/row.n:null}];
 }));
}
async function overallAggregate(db,program,epoch) {
 const {n,sum}=await first(db,`SELECT count(*)::int AS n, sum(value)::int AS sum FROM p22_stage26.admin_rating_votes
  WHERE program_id=$1 AND epoch_id=$2 AND dimension='overall'`,[program,epoch]);
 return {count:n,scoreSum:sum};
}

// C1a v2 only: the existing R1 application is the authority boundary.
// Reuse the exact current snapshot/root/blob deny vocabulary and verified
// META/ref binding, without an admission/transfer effect or new grant.
async function assertRatingV2NotDenied(repository,db,head,item) {
 if(!repository.r1)fail('RATING_NOT_AVAILABLE',404);
 if(head.scope!==packageScope||!isSha(head.snapshotHash)||
    head.snapshotId!=='sha256-'+head.snapshotHash||!isSha(item.sha256)||
    !isSha(item.capsuleV2?.closureHash))fail('RATING_NOT_AVAILABLE',404);
 const meta=await first(db,`SELECT sha256,closure_hash,payload FROM p22_stage26.v2_meta
  WHERE scope=$1 AND content_id=$2 AND revision_id=$3`,[packageScope,item.contentId,item.revisionId]);
 const p=meta?.payload;
 if(!p||meta.sha256!==item.sha256||meta.closure_hash!==item.capsuleV2.closureHash||
    digest(p)!==item.sha256||p.scope!==packageScope||p.contentId!==item.contentId||
    p.closureHash!==item.capsuleV2.closureHash||digest(p.roots)!==digest(item.capsuleV2.roots)||
    !Array.isArray(p.files)||p.files.length>64||p.files.some(f=>!descriptorValid(f))||
    new Set(p.files.map(f=>f.sha256)).size!==p.files.length)fail('RATING_NOT_AVAILABLE',404);
 const refs=(await db.query(`SELECT sha256,byte_length FROM p22_stage26.v2_blob_refs
  WHERE scope=$1 AND content_id=$2 AND revision_id=$3 ORDER BY sha256`,
  [packageScope,item.contentId,item.revisionId])).rows;
 if(digest(refs.map(r=>[r.sha256,Number(r.byte_length)]))!==
    digest(p.files.map(f=>[f.sha256,f.byteLength])))fail('RATING_NOT_AVAILABLE',404);
 const denied=await first(db,`SELECT 1 FROM p22_stage26.iam_content_denials
  WHERE (pin_kind='SNAPSHOT' AND pin_hash=$1) OR (pin_kind='ROOT' AND pin_hash=$2)
  OR (pin_kind='BLOB' AND pin_hash=ANY($3::text[])) LIMIT 1`,
  [head.snapshotHash,item.sha256,p.files.map(f=>f.sha256)]);
 if(denied)fail('IAM_CONTENT_SECURITY_DENIED',403);
}
async function currentPin(repository,db,q,{v2=false}={}) {
 const row=await first(db,`SELECT payload FROM p22_stage26.heads WHERE scope=$1`,[packageScope]);
 if(!row) fail('RATING_NOT_AVAILABLE',404);
 const snapshot=await repository.catalogSnapshot(db,row.payload);
 const item=snapshot.items.find(item=>item.contentId===q.contentId && item.revisionId===q.revisionId &&
  item.capsuleV2?.roots?.[0]?.type==='template' && item.capsuleV2.roots[0].logicalId===q.programId);
 if(!item) fail('RATING_NOT_AVAILABLE',404);
 if(v2) await assertRatingV2NotDenied(repository,db,row.payload,item);
 return item;
}

export class AdminEvents {
 constructor(repository,key) { Object.assign(this,{repository,key}); }

 async ingestContact(db,actor,q) {
  if(!fields(q,'eventId','kind','channel','occurredAt') || !identifier(q.eventId) ||
     !(q.kind==='OPENED'&&q.channel===null || q.kind==='HANDOFF'&&['telegram','email'].includes(q.channel))) {
   fail('CONTACT_EVENT_INVALID',422);
  }
  if(actor.role!=='CLIENT') fail('CLIENT_EVENT_DENIED',403);
  const eventKey=digest([actor.uid,q.eventId]);
  const prior=await first(db,'SELECT * FROM p22_stage26.admin_contact_events WHERE event_key=$1',[eventKey]);
  if(prior) return eventReceipt('contact',eventMatches(prior,q));
  const now=nowMs(this.repository);
  if(!eventTime(q.occurredAt,now)) fail('CONTACT_EVENT_TIME',422);
  await limit(db,actor.uid,'contact',now,24,60000);
  const row=await first(db,`INSERT INTO p22_stage26.admin_contact_events
   VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING uid,event_id,received_ms`,
  [eventKey,actor.uid,q.eventId,digest(q),q.kind,q.channel,q.occurredAt,now]);
  return eventReceipt('contact',row);
 }

 #viewMac(actor,keys,expiresAt) {
  return createHmac('sha256',this.key).update('p22-admin-contact-view-v1:')
   .update(digest([actor.uid,actor.iid,actor.roleVersion,actor.installationGeneration,keys,expiresAt])).digest('hex');
 }

 async contactList(db,actor,q) {
  if(!fields(q,'before','limit') || !Number.isInteger(q.limit) || q.limit<1 || q.limit>30 ||
    !(q.before===null || fields(q.before,'receivedAt','eventKey')&&
      Number.isSafeInteger(q.before.receivedAt)&&isSha(q.before.eventKey))) fail('CONTACT_LIST_INVALID',422);
  const items=(await db.query(`SELECT e.event_key AS "eventKey", kind, channel, occurred_ms AS "occurredAt",
   received_ms AS "receivedAt", a.uid IS NOT NULL AS seen FROM p22_stage26.admin_contact_events e
   LEFT JOIN p22_stage26.admin_contact_ack a ON a.event_key=e.event_key AND a.uid=$1
   WHERE ($2::bigint IS NULL OR (received_ms,e.event_key)<($2,$3))
   ORDER BY received_ms DESC,e.event_key DESC LIMIT $4`,
  [actor.uid,q.before?.receivedAt??null,q.before?.eventKey??null,q.limit+1])).rows
   .map(row=>({...row,receivedAt:Number(row.receivedAt),occurredAt:Number(row.occurredAt)}));
  const page=items.slice(0,q.limit),last=page.at(-1);
  const keys=page.filter(event=>event.kind==='HANDOFF'&&!event.seen).map(event=>event.eventKey).sort();
  const expiresAt=nowMs(this.repository)+900000;
  return {source:origin,items:page,next:items.length>q.limit?{receivedAt:last.receivedAt,eventKey:last.eventKey}:null,
   view:keys.length?{keys,expiresAt,tag:this.#viewMac(actor,keys,expiresAt)}:null};
 }

 async contactAck(db,actor,q) {
  if(!fields(q,'requestId','eventKeys','view') || !identifier(q.requestId) ||
   !fields(q.view,'keys','expiresAt','tag') || !isSha(q.view.tag) ||
   !Number.isSafeInteger(q.view.expiresAt) || !Array.isArray(q.view.keys) ||
   q.view.keys.length>30 || q.view.keys.some(key=>!isSha(key)) ||
   !Array.isArray(q.eventKeys) || !q.eventKeys.length || q.eventKeys.length>30 ||
   new Set(q.eventKeys).size!==q.eventKeys.length ||
   !q.eventKeys.every(key=>q.view.keys.includes(key))) fail('CONTACT_ACK_INVALID',422);
  const key=operationKey('contact-ack',actor,q.requestId),prior=await replay(db,key,q);
  if(prior) return prior;
  const now=nowMs(this.repository);
  const tag=this.#viewMac(actor,q.view.keys,q.view.expiresAt);
  if(q.view.expiresAt<=now || !timingSafeEqual(Buffer.from(tag,'hex'),Buffer.from(q.view.tag,'hex'))) {
   fail('CONTACT_VIEW_EXPIRED',409);
  }
  await db.query(`INSERT INTO p22_stage26.admin_contact_ack
   SELECT $1,event_key FROM p22_stage26.admin_contact_events WHERE kind='HANDOFF' AND event_key=ANY($2::text[])
   ON CONFLICT DO NOTHING`,[actor.uid,q.eventKeys]);
  return saveReceipt(db,key,q,{requestId:q.requestId,eventKeys:q.eventKeys,acknowledgedAt:now});
 }

 async ingestRating(db,actor,q) {
  if(!fields(q,'eventId','target','completedAt','outcome','answers') || !identifier(q.eventId) ||
   !targetValid(q.target) || q.outcome!=='COMPLETED' || !answerValid(q.answers)) fail('RATING_EVENT_INVALID',422);
  if(actor.role!=='CLIENT') fail('RATING_NOT_INDEPENDENT',403);
  const old=await first(db,'SELECT * FROM p22_stage26.admin_rating_events WHERE (uid,event_id)=($1,$2)',[actor.uid,q.eventId]);
  if(old) return eventReceipt('rating',eventMatches(old,q));
  const now=nowMs(this.repository),t=q.target;
  if(!eventTime(q.completedAt,now)) fail('RATING_EVENT_TIME',422);
  const program=await first(db,`SELECT p.*,e.opened_ms FROM p22_stage26.admin_programs p
   JOIN p22_stage26.admin_program_releases r USING(program_id)
   JOIN p22_stage26.admin_rating_epochs e USING(content_id,revision_id)
   JOIN p22_stage26.admin_install_releases i USING(content_id,revision_id)
   WHERE (p.program_id,r.content_id,r.revision_id,e.epoch_id,i.uid)=($1,$2,$3,$4,$5) FOR UPDATE OF p`,
  [t.programId,t.contentId,t.revisionId,t.ratingEpochId,actor.uid]);
  if(program?.author_uid===actor.uid) fail('RATING_NOT_INDEPENDENT',403);
  if(!program || q.completedAt<Number(program.opened_ms)-120000) fail('RATING_INSTALL_EVIDENCE_REQUIRED',409);
  await limit(db,actor.uid,'rating',now,24,60000);
  const before=await overallAggregate(db,t.programId,t.ratingEpochId);
  const row=await first(db,`INSERT INTO p22_stage26.admin_rating_events
   VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING uid,event_id,received_ms`,
  [actor.uid,q.eventId,digest(q),t.contentId,t.revisionId,t.ratingEpochId,q.completedAt,now,q.answers]);
  for(const dimension of dimensions) if(q.answers[dimension]!==null) {
   await db.query(`INSERT INTO p22_stage26.admin_rating_votes VALUES($1,$2,$3,$4,$5,$6,$7)
    ON CONFLICT(program_id,epoch_id,dimension,uid) DO UPDATE SET event_id=excluded.event_id,
     completed_ms=excluded.completed_ms,value=excluded.value
    WHERE (admin_rating_votes.completed_ms,admin_rating_votes.event_id)<(excluded.completed_ms,excluded.event_id)`,
   [t.programId,t.ratingEpochId,dimension,actor.uid,q.eventId,q.completedAt,q.answers[dimension]]);
  }
  if(programRatingV2AggregateChanged(before,await overallAggregate(db,t.programId,t.ratingEpochId))) {
   await db.query('UPDATE p22_stage26.admin_programs SET rating_revision=rating_revision+1 WHERE program_id=$1',[t.programId]);
  }
  return eventReceipt('rating',row);
 }

 async rating(db,q) {
  const v1=fields(q,'programId','contentId','revisionId');
  const v2=fields(q,'programId','contentId','revisionId','acceptSchemaVersion')&&q.acceptSchemaVersion===2;
  if((!v1&&!v2) || !identifier(q.programId) ||
    !identifier(q.contentId) || !isSha(q.revisionId)) fail('RATING_LOOKUP_INVALID',422);
  const item=await currentPin(this.repository,db,q,{v2});
  // One statement snapshot for the selected epoch, revision and aggregate.
  // The surrounding existing AdminV1/R1 transaction retains actor and pin checks.
  const row=await first(db,`SELECT e.epoch_id,p.rating_revision,a.n,a.sum FROM p22_stage26.admin_programs p
   JOIN p22_stage26.admin_program_releases r USING(program_id)
   JOIN p22_stage26.admin_rating_epochs e USING(content_id,revision_id)
   CROSS JOIN LATERAL (SELECT count(*)::int AS n,sum(value)::int AS sum
    FROM p22_stage26.admin_rating_votes
    WHERE program_id=p.program_id AND epoch_id=e.epoch_id AND dimension='overall') a
   WHERE (p.program_id,r.content_id,r.revision_id,r.sha256)=($1,$2,$3,$4)
   ORDER BY (e.epoch_id=p.current_epoch) DESC,e.opened_ms DESC,e.epoch_id DESC LIMIT 1`,
  [q.programId,q.contentId,q.revisionId,item.sha256]);
  if(!row) fail('RATING_NOT_AVAILABLE',404);
  if(v2)return {source:origin,...projectProgramRatingV2({programId:q.programId,
   ratingEpochId:row.epoch_id,ratingRevision:Number(row.rating_revision),count:row.n,scoreSum:row.sum})};
  const payload={schemaVersion:1,scope:packageScope,programId:q.programId,ratingEpochId:row.epoch_id,
   ratingRevision:Number(row.rating_revision),...projectionState(row.n,row.sum)};
  return {source:origin,rating:payload,ratingHash:digest(payload)};
 }

 async ratingDetail(db,q) {
  if(!fields(q,'programId','ratingEpochId') || !identifier(q.programId) || !identifier(q.ratingEpochId)) {
   fail('RATING_LOOKUP_INVALID',422);
  }
  const exists=await first(db,`SELECT 1 FROM p22_stage26.admin_rating_epochs e
   JOIN p22_stage26.admin_program_releases r USING(content_id,revision_id)
   WHERE r.program_id=$1 AND e.epoch_id=$2 LIMIT 1`,[q.programId,q.ratingEpochId]);
  if(!exists) fail('RATING_NOT_AVAILABLE',404);
  const releases=(await db.query(`SELECT r.content_id AS "contentId",r.revision_id AS "revisionId"
   FROM p22_stage26.admin_rating_epochs e JOIN p22_stage26.admin_program_releases r USING(content_id,revision_id)
   WHERE r.program_id=$1 AND e.epoch_id=$2 ORDER BY r.content_id,r.revision_id LIMIT 101`,[q.programId,q.ratingEpochId])).rows;
  return {source:origin,...q,scales:await scales(db,q.programId,q.ratingEpochId),
   releases:releases.slice(0,100),releasesTruncated:releases.length>100};
 }

 async ratingEpoch(db,actor,q) {
  if(!fields(q,'requestId','target') || !identifier(q.requestId) || !targetValid(q.target)) fail('RATING_EPOCH_INVALID',422);
  const t=q.target,key=operationKey('rating-epoch',actor,q.requestId);
  const item=await currentPin(this.repository,db,t);
  const program=await first(db,`SELECT p.* FROM p22_stage26.admin_programs p
   JOIN p22_stage26.admin_program_releases r USING(program_id)
   WHERE (p.program_id,r.content_id,r.revision_id,r.sha256)=($1,$2,$3,$4) FOR UPDATE OF p`,
  [t.programId,t.contentId,t.revisionId,item.sha256]);
  if(program?.author_uid!==actor.uid) fail('RATING_EPOCH_AUTHOR_REQUIRED',403);
  const prior=await replay(db,key,q);
  if(prior) return prior;
  if(program.current_epoch!==t.ratingEpochId) fail('RATING_EPOCH_CHANGED',409);
  const now=nowMs(this.repository);
  await limit(db,actor.uid,'epoch',now,12,60000);
  const epochId='epoch-'+digest([t.programId,key]);
  await db.query('INSERT INTO p22_stage26.admin_rating_epochs VALUES($1,$2,$3,$4)',[t.contentId,t.revisionId,epochId,now]);
  await db.query('UPDATE p22_stage26.admin_programs SET current_epoch=$2,rating_revision=rating_revision+1 WHERE program_id=$1',
   [t.programId,epochId]);
  return saveReceipt(db,key,q,{requestId:q.requestId,programId:t.programId,previousEpochId:t.ratingEpochId,ratingEpochId:epochId,openedAt:now});
 }
}

/** C-A C1a: pure projection of an already eligible program aggregate.
 * Existing-route callers perform the authority and coherent SQL checks;
 * this helper itself grants no authority or eligibility. */
export function projectProgramRatingV2({programId,ratingEpochId,ratingRevision,count,scoreSum}){
 const validId=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
 if(!validId(programId)||!validId(ratingEpochId)||!Number.isSafeInteger(ratingRevision)||ratingRevision<1||
    !Number.isSafeInteger(count)||count<0||count>Math.floor(Number.MAX_SAFE_INTEGER/5)||
    (count===0?scoreSum!==null&&scoreSum!==0:
      !Number.isSafeInteger(scoreSum)||scoreSum<count||scoreSum>5*count))
  throw Error('RATING_V2_AGGREGATE_INVALID');
 const rating={schemaVersion:2,scope:'client:public',programId,ratingEpochId,ratingRevision,
  state:count===0?'NO_RATINGS':'VISIBLE',...(count===0?{}:{count,scoreSum}),
  detailState:'SUPPRESSED',distribution:null,cohorts:null};
 return {rating,ratingHash:digest(rating)};
}
/** Compare exposed aggregate values even where strict v1 stays INSUFFICIENT.
 * A caller may use this only in a separately admitted revision producer. */
export function programRatingV2AggregateChanged(before,after){
 const checked=x=>{
  const {rating}=projectProgramRatingV2({programId:'validation',ratingEpochId:'validation',
    ratingRevision:1,count:x.count,scoreSum:x.scoreSum});
  return [rating.state,rating.count??0,rating.scoreSum??0];
 };
 return digest(checked(before))!==digest(checked(after));
}
