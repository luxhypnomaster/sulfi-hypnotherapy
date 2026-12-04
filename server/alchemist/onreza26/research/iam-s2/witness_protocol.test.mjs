import test from 'node:test';
import assert from 'node:assert/strict';
import {wire} from './node_verifier.mjs';
import {createWitnessProtocol} from './witness_protocol.mjs';
const D=wire.digest,cp=structuredClone;
function fixture(){
 let time=1000,allow=true,recover=true,valid=true;
 const state={authority:{sequence:1},business:{revision:0},security:{revision:0},receipts:[]};
 const head={namespace:'fixture',revision:0,digest:D(state),ref:'ref-0'};
 let s={head,state,receipt:null},w={version:1,namespace:'fixture',sequence:0,phase:'READY',head,lastIntent:null};
 let failW=null,failS=null,writes=0,swrites=0;
 const witness={readCurrent:async()=>cp(w),cas:async(expected,next)=>{
  if(D(w)!==expected)return false;
  if(failW==='before'){failW=null;throw Error('lost before witness');}
  w=cp(next);writes++;
  if(failW==='after'){failW=null;throw Error('lost after witness');}return true;
 }};
 const store={readCurrent:async()=>cp(s),cas:async(expected,next)=>{
  if(D(s.head)!==expected||time>=next.expiresAt)return false;
  if(failS==='before'){failS=null;throw Error('lost before store');}
  s={head:cp(next.head),state:cp(next.state),receipt:{intent:next.intent,requestDigest:next.requestDigest,authorizationDigest:next.authorizationDigest,committedAt:time}};swrites++;
  if(failS==='after'){failS=null;throw Error('lost after store');}return true;
 }};
 const make=()=>createWitnessProtocol({witness,store,clock:()=>time,authorizePrepare:async()=>allow,authorizeCommit:async()=>allow,authorizeRecovery:async()=>recover,verifyCommitted:async()=>valid});
 const proposal=(kind='HELLO',n='one')=>{
  const next=cp(s.state);next.security.revision++;if(kind==='HELLO')next.business.revision++;if(kind==='AUTHORITY')next.authority.sequence++;
  next.receipts.push(n);
  const p={version:1,namespace:'fixture',operationId:n,kind,previous:cp(s.head),next:{namespace:'fixture',revision:s.head.revision+1,digest:D(next),ref:'ref-'+n},requestDigest:D(n),authorizationDigest:D('permit-'+n),expiresAt:1020};
  return {p,next,intent:D(p)};
 };
 return {make,proposal,w:()=>cp(w),s:()=>cp(s),writes:()=>[writes,swrites],failW:x=>failW=x,failS:x=>failS=x,advance:x=>time=x,deny:()=>allow=false,denyRecovery:()=>recover=false,invalid:()=>valid=false,restoreS:x=>s=cp(x),restoreW:x=>w=cp(x)};
}
test('witness: READY -> PENDING -> store -> READY, metadata-only STATUS still advances head',async()=>{
 const f=fixture(),x=f.make(),q=f.proposal('STATUS');
 assert.equal((await x.observe()).kind,'READY_OBSERVED_NOT_ADMITTED');
 await x.start(q.p,q.next);assert.equal(f.w().phase,'PENDING');await assert.rejects(x.observe());
 await x.commitPrepared(q.intent,q.next);await assert.rejects(x.observe());
 const out=await x.finish(q.intent);assert.equal(out.kind,'RECONCILED_NOT_ADMITTED');assert.equal(f.s().state.business.revision,0);assert.equal(f.w().head.revision,1);assert.deepEqual(f.writes(),[2,1]);
});
test('witness: competing authority/admission plans serialize on exact witness CAS',async()=>{
 const f=fixture(),a=f.proposal('AUTHORITY','revocation'),b=f.proposal('HELLO','admission');
 const results=await Promise.allSettled([f.make().start(a.p,a.next),f.make().start(b.p,b.next)]);
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(f.w().phase,'PENDING');assert.deepEqual(f.writes(),[1,0]);
 const winner=f.w().intent===a.intent?a:b,loser=winner===a?b:a;
 await assert.rejects(f.make().commitPrepared(loser.intent,loser.next),{code:'S2W_INTENT'});
 await f.make().commitPrepared(winner.intent,winner.next);await f.make().finish(winner.intent);
 await assert.rejects(f.make().start(loser.p,loser.next),{code:'S2W_STALE_PLAN'});
});
test('witness: failure before prepare leaves old consistent head; lost prepare reply keeps pending',async()=>{
 const f=fixture(),q=f.proposal(),x=f.make();f.failW('before');
 await assert.rejects(x.start(q.p,q.next));assert.equal((await x.observe()).head.revision,0);
 f.failW('after');await assert.rejects(x.start(q.p,q.next));await assert.rejects(f.make().observe());assert.equal(f.w().intent,q.intent);
 await assert.rejects(f.make().finish(q.intent,{recovery:true}),{code:'S2W_UNRESOLVED'});assert.deepEqual(f.writes(),[1,0]);
});
test('witness: lost store reply reconciles exact committed receipt, never repeats store write',async()=>{
 const f=fixture(),q=f.proposal();await f.make().start(q.p,q.next);f.failS('after');
 await assert.rejects(f.make().commitPrepared(q.intent,q.next));await assert.rejects(f.make().observe());
 await assert.rejects(f.make().commitPrepared(q.intent,q.next));f.advance(1030);
 await assert.rejects(f.make().finish(q.intent),{code:'S2W_EXPIRED'});
 await f.make().finish(q.intent,{recovery:true});assert.deepEqual(f.writes(),[2,1]);
});
test('witness: uncommitted expired plan never restarts or aborts, requires explicit reconciliation outside model',async()=>{
 const f=fixture(),q=f.proposal();await f.make().start(q.p,q.next);f.failS('before');
 await assert.rejects(f.make().commitPrepared(q.intent,q.next));f.advance(1030);
 await assert.rejects(f.make().commitPrepared(q.intent,q.next));await assert.rejects(f.make().finish(q.intent,{recovery:true}));
 await assert.rejects(f.make().observe());assert.equal(f.w().phase,'PENDING');assert.deepEqual(f.writes(),[1,0]);
});
test('witness: lost final witness reply recovers observation without another commit',async()=>{
 const f=fixture(),q=f.proposal();await f.make().start(q.p,q.next);await f.make().commitPrepared(q.intent,q.next);f.failW('after');
 await assert.rejects(f.make().finish(q.intent));const r=await f.make().observe();assert.equal(r.lastIntent,q.intent);assert.equal(r.head.revision,1);assert.deepEqual(f.writes(),[2,1]);
});
test('witness: rollback of either store alone, corrupted state or missing head deny',async()=>{
 const f=fixture(),oldW=f.w(),oldS=f.s(),q=f.proposal();await f.make().start(q.p,q.next);await f.make().commitPrepared(q.intent,q.next);await f.make().finish(q.intent);
 const newW=f.w(),newS=f.s();f.restoreS(oldS);await assert.rejects(f.make().observe());f.restoreS(newS);
 f.restoreW(oldW);await assert.rejects(f.make().observe());f.restoreW(newW);
 f.restoreS({...newS,state:{...newS.state,receipts:[]}});await assert.rejects(f.make().observe());f.restoreS(null);await assert.rejects(f.make().observe());
});
test('witness: stale/denied authorization, wrong data and invalid recovery evidence fail closed',async()=>{
 const f=fixture(),q=f.proposal();await assert.rejects(f.make().start(q.p,{bad:true}));await f.make().start(q.p,q.next);
 await assert.rejects(f.make().commitPrepared(q.intent,{bad:true}));await f.make().commitPrepared(q.intent,q.next);
 f.denyRecovery();await assert.rejects(f.make().finish(q.intent,{recovery:true}),{code:'S2W_RECOVERY_AUTH'});f.invalid();await assert.rejects(f.make().finish(q.intent),{code:'S2W_UNRESOLVED'});
});
test('witness: explicit prepare and commit authorization are distinct checks',async()=>{
 const f=fixture(),q=f.proposal();await f.make().start(q.p,q.next);f.deny();
 await assert.rejects(f.make().commitPrepared(q.intent,q.next),{code:'S2W_AUTH'});assert.equal(f.w().phase,'PENDING');assert.deepEqual(f.writes(),[1,0]);
});
test('witness limitation: simultaneous rollback of both domains defeats matching read; external custody required',async()=>{
 const f=fixture(),oldW=f.w(),oldS=f.s(),q=f.proposal();await f.make().start(q.p,q.next);await f.make().commitPrepared(q.intent,q.next);await f.make().finish(q.intent);
 f.restoreW(oldW);f.restoreS(oldS);
 // Expected limitation, NOT a successful anti-rollback security proof.
 assert.equal((await f.make().observe()).head.revision,0);
});
