// Trusted internal orchestration only. Incoming requests must pass a real admission
// adapter; this module exposes no web route, credentials, or live execution.
const active=new Set(['CLAIMED','DISPATCHED','UNKNOWN']);
const fail=code=>{throw new Error(code);};
const validRun=x=>typeof x==='string'&&x.length<=128&&/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(x);
export function createOrchestrator({store,executor,clock=()=>Date.now()}){
  const lookup=(s,id)=>{const j=s.jobs.find(j=>j.id===id);if(!j)fail('JOB_NOT_FOUND');return j;};
  const internal=(e,c={},revision)=>store.apply(e,{...c,internalVerified:true},revision);
  function record(job,type,fields={},proof={}){
    const s=store.read(),j=lookup(s,job.id);
    if(j.fence!==job.fence)fail('STALE_FENCE');
    return internal({type,jobId:job.id,fence:job.fence,...fields},proof,s.revision);
  }
  function uncertain(job){
    // If even this write fails, CLAIMED/DISPATCHED is already durable.
    try{
      const s=store.read(),j=lookup(s,job.id);
      if(j.fence!==job.fence)fail('STALE_FENCE');
      if(!active.has(j.status))return j;
      return internal({type:'UNKNOWN',jobId:j.id,fence:j.fence},{},s.revision);
    }catch{fail('DISPATCH_OUTCOME_UNRECORDED');}
  }
  return {
    enqueue(request,authority){const s=store.read();return store.apply({type:'ENQUEUE',request},{authority},s.revision);},
    claimAndDispatch(jobId,executionGrant,io){
      const s=store.read();
      // The commit and readback MUST return before any network side effect.
      const job=internal({type:'CLAIM',jobId},{executionGrant},s.revision);
      let result;
      try{
        if(executionGrant.expiresAt<=clock())return uncertain(job);
        // Adapter must enforce exact scope/fence, current policy, deadline and idempotency
        // at receiver. No generic remote command or arbitrary destination.
        result=executor.dispatch(job,executionGrant,io);
      }catch{return uncertain(job);}
      if(result?.kind!=='ACCEPTED'||!validRun(result.runRef))return uncertain(job);
      try{return record(job,'DISPATCHED',{runRef:result.runRef});}
      catch{return uncertain(job);}
    },
    reconcile(jobId,io){
      const s=store.read(),job=lookup(s,jobId);
      if(!active.has(job.status))return job;
      // Read-only observation. Absence, timeout or ambiguous result is NOT evidence
      // that the remote operation did not happen. Never redispatch from this path.
      let observation;try{observation=executor.observe(job,io);}catch{return job;}
      if(observation?.kind==='FINAL'){
        // proof is trusted independent receipt verifier output, not raw HTTP JSON.
        return record(job,'RESOLVE',{receipt:observation.receipt},{verifiedReceipt:observation.proof});
      }

      if(observation?.kind==='ACCEPTED'||observation?.kind==='PROGRESS'){
        // A found run after a lost response must be independently correlated to the job/fence.
        return record(job,'OBSERVED',{runRef:observation.runRef,stage:observation.stage||'ACCEPTED'},{verifiedObservation:observation.proof});
      }
      if(observation?.kind==='UNKNOWN')return uncertain(job);
      return job;
    }
  };
}
