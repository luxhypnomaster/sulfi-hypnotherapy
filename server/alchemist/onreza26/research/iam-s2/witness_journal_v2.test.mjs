import test from 'node:test';
import assert from 'node:assert/strict';
import {wire} from './node_verifier.mjs';
import {createWitnessJournalV2} from './witness_journal_v2.mjs';
const D=wire.digest,cp=structuredClone;
function fixture(){
 let time=1000,allow=true,recover=true,verified=true,failW=null,failS=null,swrites=0,submissions=0,cancels=0,writes=0;
 const state={authority:{sequence:1},business:{revision:0},security:{revision:0},receipts:[],cancellations:[]};
 const head={namespace:'fixture',revision:0,digest:D(state),ref:'ref-0'};
 let s={head,state,receipt:null},w={version:2,namespace:'fixture',sequence:0,phase:'READY',head,lastResolution:null};
 const witness={readCurrent:async()=>cp(w),cas:async(expected,next,guard)=>{
  if(D(w)!==expected||guard.expiresAt!==null&&time>=guard.expiresAt)return false;
  if(failW==='before'){failW=null;throw Error('lost before claim');}
  w=cp(next);writes++;
  if(failW==='after'){failW=null;throw Error('lost after claim');}return true;
 }};
 function commit(x,cancel){
  if(cancel)cancels++;else submissions++;
  const p=x.plan,a=cancel?x.cancel.plan:p,claim=cancel?x.cancel.attemptId:x.claim.id;
  // In-memory atomic guard; hosted implementation remains OPEN.
  if(!allow||D(w)!==x.witnessDigest||D(s.head)!==D(x.expectedHead)||time>=a.expiresAt||D(x.nextState)!==a.next.digest)return false;
  if(failS==='before'){failS=null;throw Error('lost before store');}
  s={head:cp(a.next),state:cp(x.nextState),receipt:{intent:D(p),outcome:cancel?'CANCELLED_READ':'COMMITTED',attemptId:claim,requestDigest:p.requestDigest,authorizationDigest:a.authorizationDigest,committedAt:time}};swrites++;
  if(failS==='after'){failS=null;throw Error('lost after store');}return true;
 }
 let delayed=null;
 const store={readCurrent:async()=>cp(s),commitClaimed:async x=>{if(delayed){const d=delayed;delayed=null;d.enter();await d.wait;}return commit(x,false);},cancelClaimed:async x=>commit(x,true)};
 const delayOriginal=()=>{let release,enter;const entered=new Promise(r=>enter=r),wait=new Promise(r=>release=r);delayed={enter,wait};return {entered,release};};
 const make=()=>createWitnessJournalV2({witness,store,clock:()=>time,authorizePrepare:async()=>allow,authorizeCommit:async()=>allow,authorizeRecovery:async()=>recover,verifyCommitted:async()=>verified,authorizeCancel:async(w,s,a,next)=>allow&&D(next.authority)===D(s.state.authority)&&D(next.business)===D(s.state.business)&&D(next.security)===D(s.state.security)&&D(next.receipts)===D(s.state.receipts)&&D(next.cancellations)===D([...s.state.cancellations,w.intent])});
 const proposal=(kind='STATUS',n='one')=>{
  const next=cp(s.state);next.security.revision++;if(kind==='HELLO')next.business.revision++;if(kind==='AUTHORITY')next.authority.sequence++;
  next.receipts.push(n);
  const p={version:2,namespace:'fixture',operationId:n,kind,previous:cp(s.head),next:{namespace:'fixture',revision:s.head.revision+1,digest:D(next),ref:'ref-'+n},requestDigest:D(n),authorizationDigest:D('permit-'+n),expiresAt:1020};
  return {p,next,intent:D(p)};
 };
 const cancellation=q=>{
  const next=cp(s.state);next.cancellations.push(q.intent);
  const a={version:2,intent:q.intent,next:{namespace:'fixture',revision:q.p.previous.revision+1,digest:D(next),ref:'cancel-ref'},authorizationDigest:D('separate-recovery-permit'),expiresAt:time+20};
  return {a,next};
 };
 return {make,proposal,cancellation,delayOriginal,w:()=>cp(w),s:()=>cp(s),counts:()=>({writes,swrites,submissions,cancels}),failW:x=>failW=x,failS:x=>failS=x,advance:x=>time=x,deny:()=>allow=false,denyRecovery:()=>recover=false,invalid:()=>verified=false,restoreS:x=>s=cp(x),restoreW:x=>w=cp(x)};
}
test('journal v2 claims exactly once before store; concurrent callers and restart cannot resubmit',async()=>{
 const f=fixture(),q=f.proposal();await f.make().start(q.p,q.next);
 const r=await Promise.allSettled([f.make().commitPrepared(q.intent,q.next),f.make().commitPrepared(q.intent,q.next)]);
 assert.equal(r.filter(x=>x.status==='fulfilled').length,1);assert.equal(f.counts().submissions,1);assert.ok(f.w().attempt);
 await assert.rejects(f.make().commitPrepared(q.intent,q.next));await f.make().finish(q.intent);
 assert.equal((await f.make().observe()).lastResolution.outcome,'COMMITTED');assert.equal(f.s().state.business.revision,0);
});
test('journal v2 lost claim reply prevents any submission, even after restart',async()=>{
 const f=fixture(),q=f.proposal();await f.make().start(q.p,q.next);f.failW('after');
 await assert.rejects(f.make().commitPrepared(q.intent,q.next));assert.equal(f.counts().submissions,0);
 assert.equal((await f.make().inspectPending()).attemptClaimed,true);
 await assert.rejects(f.make().commitPrepared(q.intent,q.next));await assert.rejects(f.make().observe());
});
test('journal v2 lost store reply before write never resubmits; read-only cancellation advances whole-tree head',async()=>{
 const f=fixture(),q=f.proposal();await f.make().start(q.p,q.next);f.failS('before');
 await assert.rejects(f.make().commitPrepared(q.intent,q.next));await assert.rejects(f.make().commitPrepared(q.intent,q.next));assert.equal(f.counts().submissions,1);
 f.advance(1030);const {a,next}=f.cancellation(q);
 await f.make().cancelRead(q.intent,a,next);await assert.rejects(f.make().observe());
 await f.make().finish(q.intent);assert.equal(f.s().head.revision,1);assert.equal(f.s().state.business.revision,0);assert.deepEqual(f.s().state.cancellations,[q.intent]);assert.equal((await f.make().observe()).lastResolution.outcome,'CANCELLED_READ');
});
test('journal v2 lost successful store reply reconciles after expiry, never rewrites',async()=>{
 const f=fixture(),q=f.proposal();await f.make().start(q.p,q.next);f.failS('after');
 await assert.rejects(f.make().commitPrepared(q.intent,q.next));assert.equal((await f.make().inspectPending()).result,'COMMITTED_CANDIDATE');f.advance(1030);
 await assert.rejects(f.make().finish(q.intent));await f.make().finish(q.intent,{recovery:true});assert.equal(f.counts().swrites,1);
});
test('journal v2 cancellation is separate one-shot claim; lost cancellation reply is reconciled only',async()=>{
 const f=fixture(),q=f.proposal('DUPLICATE');await f.make().start(q.p,q.next);const {a,next}=f.cancellation(q);f.failS('after');
 await assert.rejects(f.make().cancelRead(q.intent,a,next));await assert.rejects(f.make().cancelRead(q.intent,a,next));await assert.rejects(f.make().commitPrepared(q.intent,q.next));assert.equal(f.counts().cancels,1);
 await f.make().finish(q.intent);assert.equal((await f.make().observe()).lastResolution.outcome,'CANCELLED_READ');
});
test('journal v2 authority and effect-bearing operations cannot be cancelled by read recovery',async()=>{
 for(const kind of ['AUTHORITY','HELLO','ACK','MARKER','FINAL']){
  const f=fixture(),q=f.proposal(kind);await f.make().start(q.p,q.next);const {a,next}=f.cancellation(q);
  await assert.rejects(f.make().cancelRead(q.intent,a,next),{code:'S2W2_CANCEL_PLAN'});await assert.rejects(f.make().observe());assert.equal(f.counts().swrites,0);
 }
});
test('journal v2 cancellation cannot restore old security state or mutate business',async()=>{
 const f=fixture(),q=f.proposal();await f.make().start(q.p,q.next);const {a,next}=f.cancellation(q);next.authority.sequence=0;a.next.digest=D(next);
 await assert.rejects(f.make().cancelRead(q.intent,a,next),{code:'S2W2_CANCEL_AUTH'});assert.equal(f.counts().cancels,0);
});
test('journal v2 cancellation after successful original commit denied; recover original',async()=>{
 const f=fixture(),q=f.proposal();await f.make().start(q.p,q.next);await f.make().commitPrepared(q.intent,q.next);const {a,next}=f.cancellation(q);
 await assert.rejects(f.make().cancelRead(q.intent,a,next),{code:'S2W2_CANCEL_PREDECESSOR'});await f.make().finish(q.intent);assert.equal(f.counts().cancels,0);
});
test('journal v2 recovery verifies receipt, claim, timestamp and exact last-resolution readback',async()=>{
 const f=fixture(),q=f.proposal();await f.make().start(q.p,q.next);await f.make().commitPrepared(q.intent,q.next);const good=f.s();
 f.restoreS({...good,receipt:{...good.receipt,attemptId:'a'.repeat(64)}});await assert.rejects(f.make().finish(q.intent),{code:'S2W2_UNRESOLVED'});
 f.restoreS({...good,receipt:{...good.receipt,committedAt:999}});await assert.rejects(f.make().finish(q.intent),{code:'S2W2_UNRESOLVED'});
 f.restoreS(good);await f.make().finish(q.intent);
 f.restoreS({...good,receipt:{...good.receipt,authorizationDigest:'b'.repeat(64)}});await assert.rejects(f.make().observe(),{code:'S2W2_RECEIPT'});
});
test('journal v2 no implicit v1 upgrade or genesis',async()=>{
 const f=fixture();f.restoreW({...f.w(),version:1});await assert.rejects(f.make().observe(),{code:'S2W2_READY'});f.restoreW(null);await assert.rejects(f.make().observe());
});
test('journal v2 expired or denied authorization leaves durable pending, no new mutation',async()=>{
 const f=fixture(),q=f.proposal();await f.make().start(q.p,q.next);f.deny();await assert.rejects(f.make().commitPrepared(q.intent,q.next),{code:'S2W2_AUTH'});assert.equal(f.counts().submissions,0);
});

test('journal v2 delayed original cannot commit after cancellation claim/alternate successor',async()=>{
 const f=fixture(),q=f.proposal();await f.make().start(q.p,q.next);const d=f.delayOriginal();
 const original=f.make().commitPrepared(q.intent,q.next);const denied=assert.rejects(original,{code:'S2W2_STORE_CONFLICT'});
 await d.entered;const {a,next}=f.cancellation(q);await f.make().cancelRead(q.intent,a,next);
 d.release();await denied;await f.make().finish(q.intent);
 assert.equal(f.counts().swrites,1);assert.equal((await f.make().observe()).lastResolution.outcome,'CANCELLED_READ');
});
test('journal v2 delayed claimed write cannot commit after expiry at storage boundary',async()=>{
 const f=fixture(),q=f.proposal();await f.make().start(q.p,q.next);const d=f.delayOriginal();
 const original=f.make().commitPrepared(q.intent,q.next);const denied=assert.rejects(original,{code:'S2W2_STORE_CONFLICT'});
 await d.entered;f.advance(1030);d.release();await denied;
 assert.equal(f.counts().swrites,0);assert.equal((await f.make().inspectPending()).result,'PREDECESSOR_UNRESOLVED');
});
test('journal v2 lost cancellation claim response prevents cancellation submission and normal resend',async()=>{
 const f=fixture(),q=f.proposal();await f.make().start(q.p,q.next);const {a,next}=f.cancellation(q);f.failW('after');
 await assert.rejects(f.make().cancelRead(q.intent,a,next));assert.equal(f.counts().cancels,0);
 await assert.rejects(f.make().cancelRead(q.intent,a,next));await assert.rejects(f.make().commitPrepared(q.intent,q.next));
 assert.equal((await f.make().inspectPending()).cancelClaimed,true);await assert.rejects(f.make().finish(q.intent,{recovery:true}));
});
