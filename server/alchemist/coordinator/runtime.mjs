import {createOrchestrator} from './orchestration.mjs';
const fail=code=>{throw Error(code);};
const nat=x=>Number.isSafeInteger(x)&&x>=0;
const active=new Set(['PREPARED','CLAIMED','DISPATCHED','UNKNOWN']);
const scope=j=>j.request.serverId+':'+j.request.environment;
const by=(a,b)=>a.at-b.at||(a.job.id<b.job.id?-1:a.job.id>b.job.id?1:0);

// Proposed initial envelope for a 10-minute heartbeat: ~48 minutes/day at
// 20 seconds per tick, leaving nominal headroom under consumer 90 min quota.
// Not a guaranteed provider quota; other invocations and overruns also count.
export function createCycleBudget({clock=()=>Date.now(),softMs=20000,reserveMs=5000,maxCalls=2,maxTimeoutSeconds=10}={}){
  if(!nat(softMs)||softMs<10000||softMs>240000||!nat(reserveMs)||reserveMs<1000||reserveMs>=softMs||!nat(maxCalls)||maxCalls<1||maxCalls>10||!nat(maxTimeoutSeconds)||maxTimeoutSeconds<1||maxTimeoutSeconds>30)fail('BUDGET_INVALID');
  const start=clock();if(!nat(start))fail('CLOCK_INVALID');let last=start,calls=0;
  function remaining(){const now=clock();if(!nat(now)||now<last)fail('CLOCK_REGRESSION');last=now;return Math.max(0,softMs-(now-start));}
  function canCall(){return calls<maxCalls&&remaining()>=reserveMs+1000;}
  return {
    remaining,canCall,
    takeCall(){
      if(!canCall())fail('CYCLE_BUDGET_EXHAUSTED');
      const seconds=Math.min(maxTimeoutSeconds,Math.floor((remaining()-reserveMs)/1000));
      if(seconds<1)fail('CYCLE_BUDGET_EXHAUSTED');
      calls++;return {timeoutSeconds:seconds};
    },
    usage:()=>({calls,remainingMs:remaining()})
  };
}

// A single internal tick. No sleeping, repeated busy-loop polls, implicit genesis,
// trigger creation, remote identity or network route. Admission is local trusted
// evaluation of previously verified policy, NOT client flags or remote IO.
// All external adapter calls must honour io.takeCall() immediately before EACH HTTP
// request, including redirects/token exchange. No adapter may wait for a job to finish.
export function runCoordinatorTick({store,executor,authorize,clock=()=>Date.now(),budget=createCycleBudget({clock}),maxActions=4}){
  if(!nat(maxActions)||maxActions<1||maxActions>20)fail('TICK_LIMIT_INVALID');
  const actions=[],seen=new Set();let reason='IDLE';
  const o=createOrchestrator({store,executor:{
    dispatch:(j,g)=>executor.dispatch(j,g,budget),
    observe:j=>executor.observe(j,budget)
  },clock});
  for(let i=0;i<maxActions;i++){
    if(!budget.canCall()){reason='BUDGET';break;}
    // A read failure stops the entire cycle. Never create an empty replacement.
    const s=store.read(),now=clock();
    const occupied=new Set(s.jobs.filter(j=>active.has(j.status)).map(scope));
    const candidates=s.jobs.filter(j=>!seen.has(j.id)).flatMap(j=>{
      if(active.has(j.status)&&j.nextCheckAt<=now)return [{job:j,at:j.nextCheckAt,kind:j.status==='PREPARED'?'REQUEUE_PREPARED':'OBSERVE'}];
      if(j.status==='QUEUED'&&!occupied.has(scope(j)))return [{job:j,at:j.createdAt,kind:'DISPATCH'}];
      return [];
    }).sort(by);
    if(!candidates.length){reason='IDLE';break;}
    const {job,kind}=candidates[0];seen.add(job.id);
    // A slow store read may have used the remaining budget.
    if(!budget.canCall()){reason='BUDGET';break;}
    if(kind==='REQUEUE_PREPARED'){
      try{
        const result=store.apply({type:'REQUEUE_PREPARED',jobId:job.id,fence:job.fence},{internalVerified:true},s.revision);
        actions.push({jobId:job.id,kind,status:result.status});
      }catch(e){if(['REVISION_CONFLICT','STALE_FENCE','PREPARATION_NOT_EXPIRED'].includes(e.message)){reason='CONTENDED';break;}throw e;}
    }else if(kind==='OBSERVE'){
      // Durable reservation makes overlapping ticks safe and suppresses repeated polling
      // even if the process is killed before/after the read-only request.
      let reservation;
      try{reservation=store.apply({type:'POLL_RESERVE',jobId:job.id,fence:job.fence},{internalVerified:true},s.revision);}
      catch(e){if(['REVISION_CONFLICT','POLL_NOT_DUE','STALE_FENCE'].includes(e.message)){reason='CONTENDED';break;}throw e;}
      if(!budget.canCall()){reason='BUDGET';break;}
      const observed=o.reconcile(job.id,budget,reservation.pollCount);
      actions.push({jobId:job.id,kind,status:observed.status,remoteStage:observed.remoteStage});
    }else{
      const grant=authorize(job,now);
      if(!grant){actions.push({jobId:job.id,kind:'ADMISSION_DEFERRED'});continue;}
      if(!budget.canCall()){reason='BUDGET';break;}
      try{
        const result=o.claimAndDispatch(job.id,grant,budget);
        actions.push({jobId:job.id,kind,status:result.status,remoteStage:result.remoteStage});
      }catch(e){if(['REVISION_CONFLICT','NOT_QUEUED','SERVER_BUSY_OR_UNKNOWN','EXECUTION_RECHECK_REQUIRED','PREPARATION_EXPIRED','STALE_FENCE'].includes(e.message)){reason='CONTENDED';break;}throw e;}
    }
    reason='ACTION_LIMIT';
  }
  return {reason,actions,usage:budget.usage()};
}

// Narrow low-level HTTP primitive for future authenticated transport adapters.
// Exact approved origins come from trusted configuration; never accept arbitrary
// destination from job/request JSON. No automatic redirect or hidden retry.
// Calling adapter handles HTTP result and verifies receipts separately.
export function createBudgetedFetch({UrlFetchApp,approvedOrigins}){
  if(!Array.isArray(approvedOrigins)||!approvedOrigins.length||approvedOrigins.some(x=>typeof x!=='string'||!/^https:\/\/[A-Za-z0-9.-]+$/.test(x)))fail('ORIGIN_CONFIG_INVALID');
  const allowed=new Set(approvedOrigins);
  return (url,options,budget)=>{
    const origin=typeof url==='string'&&url.match(/^(https:\/\/[A-Za-z0-9.-]+)(?:\/|$)/)?.[1];
    if(!allowed.has(origin)||/[\\\r\n]/.test(url))fail('DESTINATION_DENIED');
    const {timeoutSeconds}=budget.takeCall();
    return UrlFetchApp.fetch(url,{...options,timeoutSeconds,followRedirects:false,validateHttpsCertificates:true,muteHttpExceptions:true});
  };
}
