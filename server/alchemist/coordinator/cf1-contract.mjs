export function createCf1Contract(sha256){
  const fail=c=>{throw Error(c)}, nat=x=>Number.isSafeInteger(x)&&x>=0, pos=x=>nat(x)&&x>0;
  const obj=x=>x!==null&&typeof x==="object"&&!Array.isArray(x)&&[Object.prototype,null].includes(Object.getPrototypeOf(x));
  const id=x=>typeof x==="string"&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(x);
  const hex=(x,n)=>typeof x==="string"&&x.length===n&&/^[0-9a-f]+$/.test(x);
  const one=(x,a)=>a.includes(x);
  const exact=(x,required,optional=[])=>{if(!obj(x)||required.some(k=>!Object.hasOwn(x,k))||Object.keys(x).some(k=>!required.includes(k)&&!optional.includes(k)))fail("CF1_FIELDS");};
  const check=(ok,c="CF1_VALUE")=>{if(!ok)fail(c)};
  const list=(x,max=32)=>{check(Array.isArray(x)&&x.length<=max&&x.every(id)&&new Set(x).size===x.length);return [...x].sort()};
  const types=["diagnostic.check","backup.tick","backup.create","backup.verify","backup.restore-test","backup.maintenance","recovery.redeploy","recovery.restart","recovery.restore","recovery.failover","planned.update","planned.test","planned.maintenance"];
  const activeTypes=types.filter(x=>!["recovery.restart","recovery.restore","recovery.failover"].includes(x));
  const capabilities=["SUPPORTED","UNSUPPORTED","UNKNOWN","STALE"];
  function canonical(x,depth=0){
    check(depth<=12,"CF1_DEPTH");
    if(x===null||typeof x==="boolean"||typeof x==="string"){if(typeof x==="string")check(x.length<=4096,"CF1_LENGTH");return JSON.stringify(x)}
    if(typeof x==="number"){check(Number.isSafeInteger(x),"CF1_NUMBER");return JSON.stringify(x)}
    if(Array.isArray(x)){check(x.length<=256,"CF1_LENGTH");return "["+x.map(v=>canonical(v,depth+1)).join(",")+"]"}
    check(obj(x)&&Object.keys(x).length<=64,"CF1_OBJECT");
    return "{"+Object.keys(x).sort().map(k=>{check(id(k)&&!["__proto__","constructor","prototype"].includes(k),"CF1_KEY");return JSON.stringify(k)+":"+canonical(x[k],depth+1)}).join(",")+"}";
  }
  function digest(x){const s=canonical(x);check(s.length<=131072,"CF1_LENGTH");const h=sha256(s);check(hex(h,64),"CF1_DIGEST");return h}
  function scope(x){exact(x,["serverId","environment"]);check(id(x.serverId)&&id(x.environment));return {serverId:x.serverId,environment:x.environment}}
  const sameScope=(a,b)=>a?.serverId===b?.serverId&&a?.environment===b?.environment;
  function server(x){
    exact(x,["serverId","environment","profileRevision","providerAdapterRef","allowedTargetRefs","conflictDomainRefs","capabilities","verificationProfileRef","schedulePolicyRef"]);
    scope({serverId:x.serverId,environment:x.environment});
    check(pos(x.profileRevision)&&[x.providerAdapterRef,x.verificationProfileRef,x.schedulePolicyRef].every(id));
    const targets=list(x.allowedTargetRefs),domains=list(x.conflictDomainRefs);
    check(targets.length>0&&domains.length>0);
    check(obj(x.capabilities)&&Object.keys(x.capabilities).length<=types.length&&Object.entries(x.capabilities).every(([k,v])=>types.includes(k)&&capabilities.includes(v)));
    return {...x,allowedTargetRefs:targets,conflictDomainRefs:domains,capabilities:{...x.capabilities}};
  }
  function executor(x){
    exact(x,["executorId","platform","projectRef","trustedJobRef","allowedOperations","capabilityStatus","observedAt","validUntil"]);
    check([x.executorId,x.projectRef,x.trustedJobRef].every(id)&&one(x.platform,["GITHUB","GITLAB","MANUAL"])&&one(x.capabilityStatus,capabilities)&&nat(x.observedAt)&&nat(x.validUntil)&&x.validUntil>x.observedAt);
    const ops=list(x.allowedOperations);check(ops.every(v=>types.includes(v)));
    return {...x,allowedOperations:ops};
  }
  function intent(x,p){
    const req=["contractVersion","operationId","operationType","serverId","environment","profileRevision","conflictDomainRefs","targetRef","reasonCode","requestedAt","initiatorRef","mode","policyRevision"];
    exact(x,req,["releaseSha","backupId","incidentId","intentFingerprint"]);check(x.contractVersion===1&&activeTypes.includes(x.operationType)&&[x.operationId,x.targetRef,x.reasonCode,x.initiatorRef].every(id)&&nat(x.requestedAt)&&pos(x.policyRevision)&&one(x.mode,["AUTO","MANUAL"]));
    p=server(p);check(sameScope(x,p)&&x.profileRevision===p.profileRevision&&p.allowedTargetRefs.includes(x.targetRef)&&p.capabilities[x.operationType]==="SUPPORTED","CF1_PROFILE");
    const domains=list(x.conflictDomainRefs);check(canonical(domains)===canonical(p.conflictDomainRefs),"CF1_DOMAINS");
    if(x.incidentId!==undefined)check(id(x.incidentId));
    if(x.releaseSha!==undefined)check(hex(x.releaseSha,40));
    if(x.backupId!==undefined)check(typeof x.backupId==="string"&&/^backup-[a-f0-9]{64}$/.test(x.backupId));
    const recovery=x.operationType==="recovery.redeploy";
    const needsBackup=["backup.verify","backup.restore-test","backup.maintenance"].includes(x.operationType);
    check(recovery?!!x.releaseSha&&!!x.incidentId&&!x.backupId:x.operationType==="planned.update"?!!x.releaseSha&&!x.incidentId:!x.releaseSha&&!x.incidentId,"CF1_RECOVERY_FIELDS");
    check(needsBackup?!!x.backupId:!x.backupId,"CF1_BACKUP_FIELDS");
    const y={...x,conflictDomainRefs:domains};delete y.intentFingerprint;
    const h=digest(y);if(x.intentFingerprint!==undefined)check(x.intentFingerprint===h,"CF1_FINGERPRINT");
    return {...y,intentFingerprint:h};
  }
  function recoveryId(incidentScope,attempt){
    exact(incidentScope,["incidentId","serverId","environment","targetRef","releaseSha"]);
    check([incidentScope.incidentId,incidentScope.serverId,incidentScope.environment,incidentScope.targetRef].every(id)&&hex(incidentScope.releaseSha,40)&&pos(attempt)&&attempt<=3);
    return "op-"+digest({kind:"recovery",scope:incidentScope,attempt});
  }
  function runRef(x){
    exact(x,["platform","projectRef"],["workflowRunId","runAttempt","pipelineId","jobId","attempt","manualRef"]);
    check(id(x.projectRef));
    if(x.platform==="GITHUB"){check(id(x.workflowRunId)&&pos(x.runAttempt)&&id(x.jobId)&&Object.keys(x).length===5)}
    else if(x.platform==="GITLAB"){check(id(x.pipelineId)&&id(x.jobId)&&pos(x.attempt)&&Object.keys(x).length===5)}
    else if(x.platform==="MANUAL"){check(id(x.manualRef)&&Object.keys(x).length===3)}
    else fail("CF1_EXECUTOR_REF");
    return {...x};
  }
  function receipt(x){
    exact(x,["contractVersion","receiptId","operationId","scope","intentFingerprint","coordinatorEpoch","fence","executorRefs","providerRefs","outcome","observedAt","issuedAt","evidenceRefs","postcheckSummary","safeReleaseProofRef","authorityRevisionRef"]);
    check(x.contractVersion===1&&[x.receiptId,x.operationId,x.authorityRevisionRef].every(id)&&hex(x.intentFingerprint,64)&&pos(x.coordinatorEpoch)&&pos(x.fence)&&one(x.outcome,["PASS","FAIL","CANCELLED","REJECTED","NOT_EXECUTED"])&&nat(x.observedAt)&&nat(x.issuedAt)&&x.issuedAt>=x.observedAt);
    scope(x.scope);check(Array.isArray(x.executorRefs)&&x.executorRefs.length<=4);x.executorRefs.forEach(runRef);
    const providers=list(x.providerRefs,8),evidence=list(x.evidenceRefs,32);check(evidence.length>0);
    check(x.safeReleaseProofRef===null||id(x.safeReleaseProofRef));
    exact(x.postcheckSummary,["release","data","schema","security","readiness"]);
    check(Object.values(x.postcheckSummary).every(v=>one(v,["PASS","FAIL","UNKNOWN","NOT_APPLICABLE"])));
    return {...x,providerRefs:providers,evidenceRefs:evidence};
  }
  const stages=["ACCEPTED","QUEUED","RUNNING","WAITING","COMPLETED_UNVERIFIED"];
  function event(x){
    exact(x,["contractVersion","eventId","operationId","serverId","environment","coordinatorEpoch","fence","sourceRef","sourceEpoch","sourceSequence","eventType","observedAt","emittedAt","payload","payloadFingerprint"],["requestId","incidentId"]);
    check(x.contractVersion===1&&[x.eventId,x.operationId,x.serverId,x.environment,x.sourceRef].every(id)&&pos(x.coordinatorEpoch)&&pos(x.fence)&&pos(x.sourceEpoch)&&pos(x.sourceSequence)&&nat(x.observedAt)&&nat(x.emittedAt)&&x.emittedAt>=x.observedAt);
    for(const k of ["requestId","incidentId"])if(x[k]!==undefined)check(id(x[k]));
    const p=x.payload;
    if(one(x.eventType,["ACCEPTED","QUEUED","RUNNING","OBSERVATION"])){exact(p,["executor","stage"]);runRef(p.executor);check(stages.includes(p.stage)&&(x.eventType==="OBSERVATION"||p.stage===x.eventType));}
    else if(one(x.eventType,["PROVIDER_ACCEPTED","PROVIDER_PROGRESS"])){exact(p,["providerOperationId","status"]);check(id(p.providerOperationId)&&one(p.status,["QUEUED","RUNNING","COMPLETED","FAILED","UNKNOWN"]));}
    else if(x.eventType==="FINAL_RECEIPT"){receipt(p);}
    else if(one(x.eventType,["DIAGNOSTIC_RESULT","VERIFICATION_RESULT"])){exact(p,["evidenceRef"]);check(id(p.evidenceRef));}
    else if(x.eventType==="ERROR"){exact(p,["reasonCode"]);check(id(p.reasonCode));}
    else fail("CF1_EVENT_TYPE");
    check(hex(x.payloadFingerprint,64)&&digest(p)===x.payloadFingerprint,"CF1_EVENT_DIGEST");
    return x;
  }
  function probe(x){
    exact(x,["probeId","sourceRef","diagnosticRevision","targetRef","observedAt","validUntil","status","evidenceRef","reasonCode"]);
    check([x.probeId,x.sourceRef,x.diagnosticRevision,x.targetRef,x.evidenceRef,x.reasonCode].every(id)&&nat(x.observedAt)&&nat(x.validUntil)&&x.validUntil>x.observedAt&&one(x.status,["PASS","FAIL","UNKNOWN","NOT_APPLICABLE"]));return x;
  }
  function occurrence(x){
    exact(x,["scheduleId","scope","timezone","occurrenceKey","dueAt","deadlineAt","policyRevision"]);
    scope(x.scope);check(id(x.scheduleId)&&id(x.occurrenceKey)&&x.timezone==="UTC+03:00"&&nat(x.dueAt)&&nat(x.deadlineAt)&&x.deadlineAt>=x.dueAt&&pos(x.policyRevision));return x;
  }
  function wake(x){
    exact(x,["scopeRef","phase","reason","nextWakeAt","deadlineAt","generation","priority"]);
    check([x.scopeRef,x.phase,x.reason].every(id)&&nat(x.nextWakeAt)&&nat(x.deadlineAt)&&x.deadlineAt>=x.nextWakeAt&&pos(x.generation)&&one(x.priority,["CRITICAL","NORMAL","OPTIONAL"]));return x;
  }
  function operationMode(t){return t.startsWith("recovery.")?"RECOVERY":t==="planned.update"?"UPDATE":t==="planned.test"||t==="backup.restore-test"?"TEST":t==="planned.maintenance"||t==="backup.maintenance"?"MAINTENANCE":"NORMAL"}
  function legacy(i){check(i.operationType.startsWith("backup.")||i.operationType==="recovery.redeploy","CF1_LEGACY_UNSUPPORTED");return {version:1,requestId:i.operationId,serverId:i.serverId,environment:i.environment,operation:i.operationType,...(i.operationType==="recovery.redeploy"?{targetRef:i.targetRef,releaseSha:i.releaseSha,incidentId:i.incidentId}:{}),...(i.backupId?{backupId:i.backupId}:{})}}
  return {canonical,digest,server,executor,intent,recoveryId,scope,sameScope,runRef,receipt,event,probe,occurrence,wake,operationMode,legacy,activeTypes:[...activeTypes]};
}
