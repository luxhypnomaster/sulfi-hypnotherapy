export function createCf1ExecutorDescriptors(contract){
  const fail=c=>{throw Error(c)};
  const equal=(a,b)=>contract.digest(a)===contract.digest(b);
  function descriptor({intent,job,assignment,executorProfile,coordinatorEpoch}){
    const e=contract.executor(executorProfile);
    if(!job||job.status!=="CLAIMED"||!Number.isSafeInteger(job.fence)||job.fence<1||!Number.isSafeInteger(coordinatorEpoch)||coordinatorEpoch<1||job.request.requestId!==intent.operationId||job.request.serverId!==intent.serverId||job.request.environment!==intent.environment||job.request.operation!==intent.operationType||!assignment||assignment.executorId!==e.executorId||!assignment.requestId||!assignment.authorityRevisionRef||!Number.isSafeInteger(assignment.sendAt)||e.capabilityStatus!=="SUPPORTED"||!e.allowedOperations.includes(intent.operationType)||e.observedAt>assignment.sendAt||e.validUntil<=assignment.sendAt)fail("DESCRIPTOR_DENIED");
    const {intentFingerprint,...body}=intent;
    if(contract.digest(body)!==intentFingerprint)fail("DESCRIPTOR_FINGERPRINT");
    const inputs={operationId:intent.operationId,requestId:assignment.requestId,intentFingerprint,serverId:intent.serverId,environment:intent.environment,targetRef:intent.targetRef,operationType:intent.operationType,profileRevision:intent.profileRevision,policyRevision:intent.policyRevision,coordinatorEpoch,fence:job.fence,authorityRevisionRef:assignment.authorityRevisionRef,...(intent.releaseSha?{releaseSha:intent.releaseSha}:{}),...(intent.backupId?{backupId:intent.backupId}:{}),...(intent.incidentId?{incidentId:intent.incidentId}:{})};
    // This is a descriptor for future protected transport, not a workflow dispatch request.
    return {kind:"CONTROLLED_DESCRIPTOR",platform:e.platform,projectRef:e.projectRef,trustedJobRef:e.trustedJobRef,executorId:e.executorId,inputs};
  }
  function lookupPlan(desc,run){
    if(desc?.kind!=="CONTROLLED_DESCRIPTOR")fail("DESCRIPTOR_REQUIRED");
    if(!run)return {kind:"LOOKUP_CORRELATED_OPERATION",executorId:desc.executorId,operationId:desc.inputs.operationId,requestId:desc.inputs.requestId};
    const r=contract.runRef(run);
    if(r.platform!==desc.platform||r.projectRef!==desc.projectRef)fail("RUN_SCOPE");
    return {kind:"LOOKUP_EXACT_RUN",run:r};
  }
  function observe(desc,verified){
    if(desc?.kind!=="CONTROLLED_DESCRIPTOR"||!verified||!equal(verified.binding,desc.inputs)||verified.trustedJobRef!==desc.trustedJobRef)return {kind:"UNKNOWN"};
    const r=contract.runRef(verified.run);
    if(r.platform!==desc.platform||r.projectRef!==desc.projectRef)return {kind:"UNKNOWN"};
    const map=desc.platform==="GITHUB"?{queued:"QUEUED",requested:"QUEUED",pending:"QUEUED",waiting:"WAITING",in_progress:"RUNNING",completed:"COMPLETED_UNVERIFIED"}:desc.platform==="GITLAB"?{created:"QUEUED",pending:"QUEUED",running:"RUNNING",waiting_for_resource:"WAITING",success:"COMPLETED_UNVERIFIED",failed:"COMPLETED_UNVERIFIED",canceled:"COMPLETED_UNVERIFIED"}:{running:"RUNNING",completed:"COMPLETED_UNVERIFIED"};
    const stage=map[verified.status];
    return stage?{kind:"OBSERVATION",executor:r,stage}:{kind:"UNKNOWN"};
  }
  return {descriptor,lookupPlan,observe};
}
