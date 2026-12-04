// S2-WITNESS-01: controlled two-store protocol. Trusted ports, not a live
// storage adapter, issuer, effect gate or execution authorization.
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
function ready(w){
 check(exact(w,['version','namespace','sequence','phase','head','lastIntent'])&&w.version===1&&id(w.namespace)&&nat(w.sequence)&&w.phase==='READY'&&head(w.head).namespace===w.namespace&&(w.lastIntent===null||hex(w.lastIntent)),'S2W_READY');
 return w;
}
function plan(p){
 check(exact(p,['version','namespace','operationId','kind','previous','next','requestDigest','authorizationDigest','expiresAt'])&&p.version===1&&id(p.namespace)&&id(p.operationId)&&['AUTHORITY','HELLO','ACK','MARKER','FINAL','STATUS','DUPLICATE'].includes(p.kind)&&
 head(p.previous).namespace===p.namespace&&head(p.next).namespace===p.namespace&&p.next.revision===p.previous.revision+1&&p.next.ref!==p.previous.ref&&p.next.digest!==p.previous.digest&&hex(p.requestDigest)&&hex(p.authorizationDigest)&&nat(p.expiresAt),'S2W_PLAN');
 return p;
}
function pending(w){
 check(exact(w,['version','namespace','sequence','phase','head','lastIntent','intent','plan'])&&w.version===1&&id(w.namespace)&&nat(w.sequence)&&w.phase==='PENDING'&&head(w.head).namespace===w.namespace&&(w.lastIntent===null||hex(w.lastIntent))&&
 plan(w.plan).namespace===w.namespace&&same(w.head,w.plan.previous)&&w.intent===D(w.plan),'S2W_PENDING');return w;
}
function observation(s){
 check(exact(s,['head','state','receipt'])&&head(s.head).digest===D(s.state),'S2W_STORE');
 return s;
}
function receiptMatches(s,p){
 const r=s.receipt;
 return exact(r,['intent','requestDigest','authorizationDigest','committedAt'])&&r.intent===D(p)&&r.requestDigest===p.requestDigest&&r.authorizationDigest===p.authorizationDigest&&nat(r.committedAt)&&r.committedAt<p.expiresAt;
}
// Port reads must be independently authenticated, current and immutable;
// CAS returns exact success or throws. No initialization on missing state.
// Store CAS must independently enforce expiry, authorization, exact prepared
// state and parent at its linearization point; no effects in this model.
export function createWitnessProtocol({witness,store,clock,authorizePrepare,authorizeCommit,authorizeRecovery,verifyCommitted}){
 check([clock,authorizePrepare,authorizeCommit,authorizeRecovery,verifyCommitted].every(f=>typeof f==='function')&&typeof witness?.readCurrent==='function'&&typeof witness?.cas==='function'&&typeof store?.readCurrent==='function'&&typeof store?.cas==='function','S2W_CONFIG');
 async function matchingReady(){
  const w=ready(await witness.readCurrent());
  const s=observation(await store.readCurrent());
  check(same(w.head,s.head)&&same(w,await witness.readCurrent()),'S2W_MISMATCH');
  return {w,s};
 }
 async function start(p,nextState){
  p=copy(plan(p));nextState=copy(nextState);
  const {w,s}=await matchingReady();
  check(same(p.previous,w.head)&&D(nextState)===p.next.digest&&clock()<p.expiresAt,'S2W_STALE_PLAN');
  check(await authorizePrepare(copy(p),copy(s),copy(nextState))===true,'S2W_AUTH');
  check(clock()<p.expiresAt,'S2W_EXPIRED');
  const next={...w,sequence:w.sequence+1,phase:'PENDING',intent:D(p),plan:p};
  check(nat(next.sequence),'S2W_CAPACITY');
  check(await witness.cas(D(w),copy(next))===true,'S2W_WITNESS_CONFLICT');
  check(same(next,await witness.readCurrent()),'S2W_WITNESS_UNKNOWN');
  return {kind:'PREPARED_NOT_ADMITTED',intent:next.intent};
 }
 async function commitPrepared(intent,nextState){
  const w=pending(await witness.readCurrent()),p=w.plan;
  check(w.intent===intent&&D(nextState)===p.next.digest,'S2W_INTENT');
  nextState=copy(nextState);
  const s=observation(await store.readCurrent());
  check(same(s.head,p.previous)&&clock()<p.expiresAt,'S2W_STORE_CONFLICT_OR_EXPIRED');
  check(await authorizeCommit(copy(p),copy(s),copy(nextState),copy(w))===true,'S2W_AUTH');
  check(clock()<p.expiresAt&&same(w,await witness.readCurrent()),'S2W_STALE_COMMIT');
  // No automatic repeat if result is lost. No store write when already at next.
  check(await store.cas(D(s.head),{head:copy(p.next),state:nextState,intent,requestDigest:p.requestDigest,authorizationDigest:p.authorizationDigest,expiresAt:p.expiresAt})===true,'S2W_STORE_CONFLICT');
  const actual=observation(await store.readCurrent());
  check(same(actual.head,p.next)&&receiptMatches(actual,p)&&await verifyCommitted(copy(actual),copy(p))===true,'S2W_STORE_UNKNOWN');
  return {kind:'STORED_PENDING_WITNESS',intent};
 }
 async function finish(intent,{recovery=false}={}){
  const w=pending(await witness.readCurrent()),p=w.plan;
  check(w.intent===intent,'S2W_INTENT');
  const s=observation(await store.readCurrent());
  // Uncommitted predecessor and any divergent head remain locked. No abort
  // or automatic retry/rebind. Expired evidence cannot make a new commit.
  check(same(s.head,p.next)&&receiptMatches(s,p)&&await verifyCommitted(copy(s),copy(p))===true,'S2W_UNRESOLVED');
  if(recovery)check(await authorizeRecovery(copy(w),copy(s))===true,'S2W_RECOVERY_AUTH');
  else check(clock()<p.expiresAt,'S2W_EXPIRED');
  check(same(w,await witness.readCurrent())&&same(s,await store.readCurrent()),'S2W_CHANGED');
  const next={version:1,namespace:w.namespace,sequence:w.sequence+1,phase:'READY',head:copy(s.head),lastIntent:intent};
  check(nat(next.sequence),'S2W_CAPACITY');
  check(await witness.cas(D(w),copy(next))===true,'S2W_WITNESS_CONFLICT');
  const actual=await matchingReady();
  check(same(next,actual.w)&&same(s,actual.s),'S2W_READBACK_UNKNOWN');
  return {kind:'RECONCILED_NOT_ADMITTED',intent,head:copy(next.head)};
 }
 // Observation only: this is not a grant or a lease. An effect boundary must
 // participate in the same serialization protocol; double-read alone cannot
 // rule out a new PENDING immediately after the observation.
 async function observe(){
  const {w,s}=await matchingReady();
  return {kind:'READY_OBSERVED_NOT_ADMITTED',sequence:w.sequence,head:copy(s.head),lastIntent:w.lastIntent};
 }
 return Object.freeze({start,commitPrepared,finish,observe});
}
