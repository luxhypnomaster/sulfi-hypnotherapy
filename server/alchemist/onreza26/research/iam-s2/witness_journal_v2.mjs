import {wire} from './node_verifier.mjs';
const D=wire.digest,copy=structuredClone;
const check=(x,code)=>{if(!x)throw Object.assign(Error(code),{code});};
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(x);
const nat=x=>Number.isSafeInteger(x)&&x>=0;
const exact=(x,k)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===k.length&&k.every(a=>Object.hasOwn(x,a));
const same=(a,b)=>wire.canonical(a)===wire.canonical(b);
function head(x){
 check(exact(x,['namespace','revision','digest','ref'])&&id(x.namespace)&&nat(x.revision)&&hex(x.digest)&&id(x.ref),'S2W_HEAD');return x;
}
// Explicit witness v2: v1 is regression-only, no implicit migration.
function ready(w){
 check(exact(w,['version','namespace','sequence','phase','head','lastResolution'])&&w.version===2&&id(w.namespace)&&nat(w.sequence)&&w.phase==='READY'&&head(w.head).namespace===w.namespace&&
 (w.lastResolution===null||exact(w.lastResolution,['intent','outcome','receiptDigest'])&&hex(w.lastResolution.intent)&&['COMMITTED','CANCELLED_READ'].includes(w.lastResolution.outcome)&&hex(w.lastResolution.receiptDigest)),'S2W2_READY');return w;
}
function plan(p){
 check(exact(p,['version','namespace','operationId','kind','previous','next','requestDigest','authorizationDigest','expiresAt'])&&p.version===2&&id(p.namespace)&&id(p.operationId)&&['AUTHORITY','HELLO','ACK','MARKER','FINAL','STATUS','DUPLICATE'].includes(p.kind)&&
 head(p.previous).namespace===p.namespace&&head(p.next).namespace===p.namespace&&p.next.revision===p.previous.revision+1&&p.next.ref!==p.previous.ref&&p.next.digest!==p.previous.digest&&hex(p.requestDigest)&&hex(p.authorizationDigest)&&nat(p.expiresAt),'S2W2_PLAN');return p;
}
function cancelPlan(a,p){
 check(exact(a,['version','intent','next','authorizationDigest','expiresAt'])&&a.version===2&&a.intent===D(p)&&['STATUS','DUPLICATE'].includes(p.kind)&&
 head(a.next).namespace===p.namespace&&a.next.revision===p.previous.revision+1&&a.next.ref!==p.previous.ref&&a.next.ref!==p.next.ref&&a.next.digest!==p.previous.digest&&a.next.digest!==p.next.digest&&hex(a.authorizationDigest)&&nat(a.expiresAt),'S2W2_CANCEL_PLAN');return a;
}
function pending(w){
 check(exact(w,['version','namespace','sequence','phase','head','lastResolution','intent','plan','attempt','cancel'])&&w.version===2&&id(w.namespace)&&nat(w.sequence)&&w.phase==='PENDING'&&head(w.head).namespace===w.namespace&&plan(w.plan).namespace===w.namespace&&same(w.head,w.plan.previous)&&w.intent===D(w.plan),'S2W2_PENDING');
 if(w.attempt!==null)check(exact(w.attempt,['id','claimedAt'])&&hex(w.attempt.id)&&nat(w.attempt.claimedAt)&&w.attempt.claimedAt<w.plan.expiresAt,'S2W2_ATTEMPT');
 if(w.cancel!==null)check(exact(w.cancel,['plan','attemptId','claimedAt'])&&cancelPlan(w.cancel.plan,w.plan)&&hex(w.cancel.attemptId)&&nat(w.cancel.claimedAt)&&w.cancel.claimedAt<w.cancel.plan.expiresAt,'S2W2_CANCEL');
 return w;
}
function observation(s){
 check(exact(s,['head','state','receipt'])&&head(s.head).digest===D(s.state),'S2W2_STORE');return s;
}
function matchingReceipt(s,w,now){
 const p=w.plan,r=s.receipt;
 if(!exact(r,['intent','outcome','attemptId','requestDigest','authorizationDigest','committedAt'])||r.intent!==w.intent||r.requestDigest!==p.requestDigest||!nat(r.committedAt)||r.committedAt>now)return false;
 if(r.outcome==='COMMITTED')return !!w.attempt&&r.attemptId===w.attempt.id&&same(s.head,p.next)&&r.authorizationDigest===p.authorizationDigest&&r.committedAt>=w.attempt.claimedAt&&r.committedAt<p.expiresAt;
 if(r.outcome==='CANCELLED_READ')return !!w.cancel&&r.attemptId===w.cancel.attemptId&&same(s.head,w.cancel.plan.next)&&r.authorizationDigest===w.cancel.plan.authorizationDigest&&r.committedAt>=w.cancel.claimedAt&&r.committedAt<w.cancel.plan.expiresAt;
 return false;
}
// All ports are trusted independently authenticated storage/authorization ports.
// Witness CAS and store CAS MUST enforce guards at actual linearization point.
// A durable claim is one-shot. A new process never inherits permission to send.
// No execution, signer or production provider adapter in this module.
export function createWitnessJournalV2({witness,store,clock,authorizePrepare,authorizeCommit,authorizeCancel,authorizeRecovery,verifyCommitted}){
 check([clock,authorizePrepare,authorizeCommit,authorizeCancel,authorizeRecovery,verifyCommitted].every(f=>typeof f==='function')&&typeof witness?.readCurrent==='function'&&typeof witness?.cas==='function'&&typeof store?.readCurrent==='function'&&typeof store?.commitClaimed==='function'&&typeof store?.cancelClaimed==='function','S2W2_CONFIG');
 const now=()=>{const t=clock();check(nat(t),'S2W2_CLOCK');return t};
 async function matchingReady(){
  const w=ready(await witness.readCurrent()),s=observation(await store.readCurrent());
  check(same(w.head,s.head)&&same(w,await witness.readCurrent()),'S2W2_MISMATCH');
  if(w.lastResolution)check(s.receipt&&s.receipt.intent===w.lastResolution.intent&&s.receipt.outcome===w.lastResolution.outcome&&D(s.receipt)===w.lastResolution.receiptDigest,'S2W2_RECEIPT');
  return {w,s};
 }
 async function publish(w,n,expiresAt=null){
  check(nat(n.sequence)&&n.sequence===w.sequence+1&&(expiresAt===null||now()<expiresAt),'S2W2_EXPIRED');
  check(await witness.cas(D(w),copy(n),{expiresAt})===true,'S2W2_WITNESS_CONFLICT');
  check(same(n,await witness.readCurrent()),'S2W2_WITNESS_UNKNOWN');
 }
 async function start(p,nextState){
  p=copy(plan(p));nextState=copy(nextState);
  const {w,s}=await matchingReady();
  check(same(p.previous,w.head)&&D(nextState)===p.next.digest&&now()<p.expiresAt,'S2W2_STALE_PLAN');
  check(await authorizePrepare(copy(p),copy(s),copy(nextState))===true,'S2W2_AUTH');
  const n={...w,sequence:w.sequence+1,phase:'PENDING',intent:D(p),plan:p,attempt:null,cancel:null};
  await publish(w,n,p.expiresAt);
  return {kind:'PREPARED_NOT_ADMITTED',intent:n.intent};
 }
 async function commitPrepared(intent,nextState){
  const w=pending(await witness.readCurrent()),p=w.plan;
  check(w.intent===intent&&w.attempt===null&&w.cancel===null&&D(nextState)===p.next.digest,'S2W2_ATTEMPT_UNAVAILABLE');
  nextState=copy(nextState);const s=observation(await store.readCurrent());
  check(same(s.head,p.previous)&&now()<p.expiresAt,'S2W2_STALE_PLAN');
  check(await authorizeCommit(copy(p),copy(s),copy(nextState),copy(w))===true,'S2W2_AUTH');
  const a={id:D(['S2W2_ATTEMPT',intent,w.sequence+1]),claimedAt:now()};
  const n={...w,sequence:w.sequence+1,attempt:a};
  await publish(w,n,p.expiresAt);
  // Only this successful CAS/readback call may submit. If it crashes, no
  // other caller can reuse claim. Store enforces exact claim, current
  // authorization, expiration and single commit at linearization.
  check(now()<p.expiresAt&&same(n,await witness.readCurrent()),'S2W2_CLAIM_CHANGED');
  check(await store.commitClaimed({expectedHead:copy(p.previous),witnessDigest:D(n),claim:copy(a),plan:copy(p),nextState})===true,'S2W2_STORE_CONFLICT');
  const actual=observation(await store.readCurrent());
  check(matchingReceipt(actual,n,now())&&actual.receipt.outcome==='COMMITTED'&&await verifyCommitted(copy(actual),copy(n))===true,'S2W2_STORE_UNKNOWN');
  return {kind:'STORED_PENDING_WITNESS',intent};
 }
 // Controlled cancellation for read-only business operations ONLY. Even
 // an unattempted authority mutation must not silently resurrect grants.
 // Cancellation commits alternate successor with durable cancellation
 // tombstone, preserves business/security/authority semantics as verified
 // by trusted authorizeCancel and store at commit. Never rewind head.
 async function cancelRead(intent,a,nextState){
  const w=pending(await witness.readCurrent()),p=w.plan;
  a=copy(cancelPlan(a,p));nextState=copy(nextState);
  check(w.intent===intent&&w.cancel===null&&D(nextState)===a.next.digest&&now()<a.expiresAt,'S2W2_CANCEL_UNAVAILABLE');
  const s=observation(await store.readCurrent());
  check(same(s.head,p.previous),'S2W2_CANCEL_PREDECESSOR');
  check(await authorizeCancel(copy(w),copy(s),copy(a),copy(nextState))===true,'S2W2_CANCEL_AUTH');
  const c={plan:a,attemptId:D(['S2W2_CANCEL',intent,w.sequence+1,D(a)]),claimedAt:now()};
  const n={...w,sequence:w.sequence+1,cancel:c};
  await publish(w,n,a.expiresAt);
  check(now()<a.expiresAt&&same(n,await witness.readCurrent()),'S2W2_CANCEL_CHANGED');
  // Atomic store port: deny/fence original attempt and commit alternate
  // successor + tombstone/receipt in SAME CAS; if original already won,
  // reject and recover original receipt. No deletion/reset of replay data.
  check(await store.cancelClaimed({expectedHead:copy(p.previous),witnessDigest:D(n),originalClaim:copy(w.attempt),plan:copy(p),cancel:copy(c),nextState})===true,'S2W2_CANCEL_CONFLICT');
  const actual=observation(await store.readCurrent());
  check(matchingReceipt(actual,n,now())&&actual.receipt.outcome==='CANCELLED_READ'&&await verifyCommitted(copy(actual),copy(n))===true,'S2W2_CANCEL_UNKNOWN');
  return {kind:'CANCEL_STORED_PENDING_WITNESS',intent};
 }
 async function finish(intent,{recovery=false}={}){
  const w=pending(await witness.readCurrent()),p=w.plan,s=observation(await store.readCurrent());
  check(w.intent===intent&&matchingReceipt(s,w,now())&&await verifyCommitted(copy(s),copy(w))===true,'S2W2_UNRESOLVED');
  const expiresAt=s.receipt.outcome==='COMMITTED'?p.expiresAt:w.cancel.plan.expiresAt;
  // Recovery recognizes historical valid commit, never authorizes a new
  // mutation or releases an effect fence. Port must authenticate recovery.
  if(recovery)check(await authorizeRecovery(copy(w),copy(s))===true,'S2W2_RECOVERY_AUTH');
  else check(now()<expiresAt,'S2W2_EXPIRED');
  check(same(w,await witness.readCurrent())&&same(s,await store.readCurrent()),'S2W2_CHANGED');
  const n={version:2,namespace:w.namespace,sequence:w.sequence+1,phase:'READY',head:copy(s.head),lastResolution:{intent,outcome:s.receipt.outcome,receiptDigest:D(s.receipt)}};
  await publish(w,n,recovery?null:expiresAt);
  const actual=await matchingReady();check(same(n,actual.w)&&same(s,actual.s),'S2W2_READBACK');
  return {kind:'RECONCILED_NOT_ADMITTED',resolution:copy(n.lastResolution),head:copy(n.head)};
 }
 // Internal trusted recovery read only, no external receipt/authority.
 async function inspectPending(){
  const w=pending(await witness.readCurrent()),s=observation(await store.readCurrent());
  check(same(w,await witness.readCurrent()),'S2W2_CHANGED');
  const result=matchingReceipt(s,w,now())?'COMMITTED_CANDIDATE':same(s.head,w.plan.previous)?'PREDECESSOR_UNRESOLVED':'DIVERGENT';
  return {kind:'PENDING_INSPECTED_NOT_ADMITTED',intent:w.intent,attemptClaimed:!!w.attempt,cancelClaimed:!!w.cancel,result};
 }
 async function observe(){
  const {w,s}=await matchingReady();return {kind:'READY_OBSERVED_NOT_ADMITTED',sequence:w.sequence,head:copy(s.head),lastResolution:copy(w.lastResolution)};
 }
 return Object.freeze({start,commitPrepared,cancelRead,finish,inspectPending,observe});
}
