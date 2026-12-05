import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createSnapshotStore} from './storage.mjs';
import {createOrchestrator} from './orchestration.mjs';
import {createCycleBudget,runCoordinatorTick,createBudgetedFetch} from './runtime.mjs';
function fixture(){
  let now=1000000,locked=false,hook=()=>{};const map=new Map();
  const clock=()=>now,port={withLock(fn){assert(!locked);locked=true;try{return fn();}finally{locked=false;}},get:k=>map.get(k)??null,keys:()=>[...map.keys()],set(k,v){hook(k,v);map.set(k,v);},sha256:s=>createHash('sha256').update(s).digest('hex')};
  const reopen=()=>createSnapshotStore(port,{clock});
  const store=reopen();store.initialize();
  const grant=j=>({verified:true,jobId:j.id,policyRevision:1,expiresAt:now+120000});
  const enqueue=(id='one',serverId='p22')=>{
    const r={version:1,requestId:id,serverId,environment:'staging',operation:'backup.tick'};
    return createOrchestrator({store,executor:{},clock}).enqueue(r,{verified:true,mode:'AUTO',principalRef:'scheduler',policyAdmitted:true,policyRevision:1,expiresAt:now+120000,requestId:id,serverId,environment:'staging',operation:'backup.tick'});
  };
  const tick=(executor,extra={})=>runCoordinatorTick({store:reopen(),clock,executor,authorize:grant,...extra});
  const final=j=>{const receipt={receiptId:'receipt',jobId:j.id,fence:j.fence,operation:j.request.operation,serverId:j.request.serverId,environment:j.request.environment,status:'PASS',runRef:j.runRef||'run1',final:true};return {kind:'FINAL',receipt,proof:{verified:true,receiptId:receipt.receiptId,jobId:j.id,fence:j.fence,status:'PASS',runRef:receipt.runRef,safeToRelease:true}};};
  const progress=(j,stage='RUNNING')=>({kind:'PROGRESS',runRef:'run1',stage,proof:{verified:true,jobId:j.id,fence:j.fence,runRef:'run1',stage}});
  return {clock,store,reopen,grant,enqueue,tick,final,progress,advance:ms=>{now+=ms;},hook:f=>{hook=f;}};
}
test('idle ticks do no network work',()=>{const f=fixture();assert.equal(f.tick({dispatch(){assert.fail();},observe(){assert.fail();}}).usage.calls,0);});
test('hours-long execution resumes across separate ticks without redispatch',()=>{
  const f=fixture(),j=f.enqueue();let sends=0,polls=0;
  const executor={dispatch(j,g,io){io.takeCall();sends++;return {kind:'ACCEPTED',runRef:'run1'};},observe(j,io){io.takeCall();polls++;return polls===1?f.progress(j,'QUEUED'):polls===2?f.progress(j):f.final(j);}};
  assert.equal(f.tick(executor).actions[0].status,'DISPATCHED');
  assert.equal(f.tick(executor).actions.length,0);
  f.advance(60000);assert.equal(f.tick(executor).actions[0].remoteStage,'QUEUED');
  const s=f.reopen().read().jobs[0];assert.equal(s.pollCount,1);assert.equal(s.nextCheckAt,f.clock()+300000);
  f.advance(299999);assert.equal(f.tick(executor).actions.length,0);
  f.advance(1);assert.equal(f.tick(executor).actions[0].remoteStage,'RUNNING');
  f.advance(3*3600000);assert.equal(f.tick(executor).actions[0].status,'PASS');
  assert.equal(sends,1);assert.equal(polls,3);assert.equal(f.reopen().read().jobs[0].nextCheckAt,null);
});
test('lost response can attach verified run and observe it without another send',()=>{
  const f=fixture();f.enqueue();let sends=0;
  const executor={dispatch(j,g,io){io.takeCall();sends++;throw Error('timeout');},observe(j,io){io.takeCall();return f.progress(j);}};
  assert.equal(f.tick(executor).actions[0].status,'UNKNOWN');f.advance(60000);
  assert.equal(f.tick(executor).actions[0].remoteStage,'RUNNING');assert.equal(sends,1);assert.equal(f.reopen().read().jobs[0].runRef,'run1');
});
test('unverified or conflicting run cannot attach',()=>{
  const f=fixture();f.enqueue();const executor={dispatch(j,g,io){io.takeCall();throw Error('timeout');},observe(j,io){io.takeCall();return {kind:'PROGRESS',runRef:'run1',stage:'RUNNING',proof:{verified:false}};}};
  f.tick(executor);f.advance(60000);assert.throws(()=>f.tick(executor),/VERIFIED_OBSERVATION_REQUIRED/);assert.equal(f.reopen().read().jobs[0].status,'UNKNOWN');
});
test('durable poll reservation survives killed observer and suppresses overlapping ticks',()=>{
  const f=fixture();f.enqueue();let polls=0;
  const executor={dispatch(j,g,io){io.takeCall();return {kind:'ACCEPTED',runRef:'run1'};},observe(j,io){io.takeCall();polls++;assert.equal(f.tick(executor).actions.length,0);throw Error('timeout');}};
  f.tick(executor);f.advance(60000);f.tick(executor);assert.equal(f.tick(executor).actions.length,0);assert.equal(polls,1);
});
test('absent remote run never unlocks target and backoff grows',()=>{
  const f=fixture();f.enqueue();f.enqueue('two');let sends=0;
  const executor={dispatch(j,g,io){io.takeCall();sends++;throw Error('timeout');},observe(j,io){io.takeCall();return {kind:'ABSENT'};}};
  f.tick(executor);f.advance(60000);f.tick(executor);const a=f.reopen().read().jobs[0];assert.equal(a.status,'UNKNOWN');assert.equal(a.nextCheckAt-f.clock(),300000);
  f.advance(300000);f.tick(executor);assert.equal(f.reopen().read().jobs[0].nextCheckAt-f.clock(),600000);assert.equal(sends,1);
});
test('separate servers progress while one is awaiting remote execution',()=>{
  const f=fixture();f.enqueue('a','first');f.enqueue('b','second');
  const executor={dispatch(j,g,io){io.takeCall();return {kind:'ACCEPTED',runRef:'run1'};}};
  assert.equal(f.tick(executor).actions.length,2);
});
test('short cycle stops before starting next network operation',()=>{
  const f=fixture();f.enqueue('a','first');f.enqueue('b','second');
  const executor={dispatch(j,g,io){const p=io.takeCall();assert.equal(p.timeoutSeconds,10);f.advance(16000);return {kind:'ACCEPTED',runRef:'run1'};}};
  const r=f.tick(executor);assert.equal(r.reason,'BUDGET');assert.equal(r.actions.length,1);assert.equal(f.reopen().read().jobs.filter(j=>j.status==='QUEUED').length,1);
});
test('fetch timeout shrinks with remaining budget and strips unsafe redirect/TLS options',()=>{
  let t=1000;const b=createCycleBudget({clock:()=>t});t+=11000;let observed;
  const fetch=createBudgetedFetch({approvedOrigins:['https://api.github.com'],UrlFetchApp:{fetch(url,opt){observed=opt;return 'ok';}}});
  assert.equal(fetch('https://api.github.com/repos/a/b',{timeoutSeconds:360,followRedirects:true,validateHttpsCertificates:false},b),'ok');
  assert.equal(observed.timeoutSeconds,4);assert.equal(observed.followRedirects,false);assert.equal(observed.validateHttpsCertificates,true);
  assert.throws(()=>fetch('https://api.github.com.evil.example/a',{},b),/DESTINATION_DENIED/);
  assert.throws(()=>fetch('https://api.github.com@evil.example/a',{},b),/DESTINATION_DENIED/);
  t+=4000;assert.throws(()=>fetch('https://api.github.com/repos/a/b',{},b),/CYCLE_BUDGET_EXHAUSTED/);
});
test('budget call limit and clock rollback fail closed',()=>{
  let t=1000;const b=createCycleBudget({clock:()=>t,maxCalls:1});b.takeCall();assert.throws(()=>b.takeCall(),/CYCLE_BUDGET_EXHAUSTED/);
  t=999;assert.throws(()=>b.remaining(),/CLOCK_REGRESSION/);
});
test('hard interruption after claim leaves an observation-only recovery',()=>{
  const f=fixture();f.enqueue();let send=0;
  const executor={dispatch(j,g,io){io.takeCall();send++;throw Error('process interrupted');},observe(j,io){io.takeCall();return f.final(j);}};
  f.tick(executor);f.advance(60000);assert.equal(f.tick(executor).actions[0].status,'PASS');assert.equal(send,1);
});
test('deferred admission does not claim or use network',()=>{
  const f=fixture();f.enqueue();const r=f.tick({dispatch(){assert.fail();}},{authorize:()=>null});assert.equal(r.actions[0].kind,'ADMISSION_DEFERRED');assert.equal(f.reopen().read().jobs[0].status,'QUEUED');
});

test('interruption before BEGIN_SEND is safely requeued, old fence cannot send',()=>{
  const f=fixture(),j=f.enqueue();const g=f.grant(j);
  const old=f.store.apply({type:'CLAIM',jobId:j.id},{internalVerified:true,executionGrant:g},f.store.read().revision);
  assert.equal(old.status,'PREPARED');let sends=0,polls=0;
  const executor={dispatch(j,g,io){io.takeCall();sends++;return {kind:'ACCEPTED',runRef:'run1'};},observe(){polls++;}};
  assert.equal(f.tick(executor).actions.length,0);
  f.advance(60000);assert.equal(f.tick(executor).actions[0].kind,'REQUEUE_PREPARED');
  assert.equal(f.reopen().read().jobs[0].status,'QUEUED');
  assert.throws(()=>f.store.apply({type:'BEGIN_SEND',jobId:j.id,fence:old.fence},{internalVerified:true,executionGrant:f.grant(j)},f.store.read().revision),/STALE_FENCE/);
  assert.equal(f.tick(executor).actions[0].status,'DISPATCHED');
  assert.equal(f.reopen().read().jobs[0].fence,old.fence+1);assert.equal(sends,1);assert.equal(polls,0);
});
test('expired preparation cannot initiate external IO',()=>{
  const f=fixture(),j=f.enqueue();const old=f.store.apply({type:'CLAIM',jobId:j.id},{internalVerified:true,executionGrant:f.grant(j)},f.store.read().revision);
  f.advance(60000);
  assert.throws(()=>f.store.apply({type:'BEGIN_SEND',jobId:j.id,fence:old.fence},{internalVerified:true,executionGrant:f.grant(j)},f.store.read().revision),/PREPARATION_EXPIRED/);
});
test('later poll generation prevents delayed progress from overwriting newer observation',()=>{
  const f=fixture();f.enqueue();let polls=0;
  const executor={dispatch(j,g,io){io.takeCall();return {kind:'ACCEPTED',runRef:'run1'};},observe(j,io){
    io.takeCall();polls++;
    if(polls===1){f.advance(300000);f.tick(executor);return f.progress(j,'QUEUED');}
    return f.progress(j,'RUNNING');
  }};
  f.tick(executor);f.advance(60000);f.tick(executor);
  assert.equal(f.reopen().read().jobs[0].remoteStage,'RUNNING');assert.equal(polls,2);
});
