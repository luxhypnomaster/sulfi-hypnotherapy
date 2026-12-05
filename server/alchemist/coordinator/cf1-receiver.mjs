export function createCf1ReceiverGate({contract:c,ports}){
  // Portable CONTROLLED model of a single independent receiver CAS domain.
  // Never invoke a provider or return an actual transport permit.
  const fail=x=>{throw Error(x)},check=(ok,x)=>{if(!ok)fail(x)},clone=x=>JSON.parse(JSON.stringify(x));
  const id=x=>typeof x==="string"&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(x);
  const nat=x=>Number.isSafeInteger(x)&&x>=0,pos=x=>nat(x)&&x>0;
  const live=new Set(["RESERVED","EFFECT_RESERVED","UNKNOWN"]);
  function empty(){return {version:1,revision:0,nextFence:1,lastAt:0,records:[]}}
  function validate(s){
    check(s&&s.version===1&&nat(s.revision)&&pos(s.nextFence)&&nat(s.lastAt)&&Array.isArray(s.records)&&s.records.length<=64,"RECEIVER_STATE");
    const operations=new Set(),requests=new Set(),fences=new Set(),domains=new Set();
    for(const r of s.records){
      check(r&&r.binding&&r.bindingDigest===c.digest(r.binding)&&id(r.binding.operationId)&&id(r.binding.requestId)&&pos(r.receiverFence)&&r.receiverFence<s.nextFence&&["RESERVED","EFFECT_RESERVED","UNKNOWN","CLOSED"].includes(r.phase)&&nat(r.admittedAt)&&nat(r.updatedAt)&&r.updatedAt>=r.admittedAt&&r.updatedAt<=s.lastAt,"RECEIVER_RECORD");
      check(!operations.has(r.binding.operationId)&&!requests.has(r.binding.requestId)&&!fences.has(r.receiverFence),"RECEIVER_REPLAY");operations.add(r.binding.operationId);requests.add(r.binding.requestId);fences.add(r.receiverFence);
      if(live.has(r.phase))for(const d of r.binding.conflictDomainRefs){check(!domains.has(d),"RECEIVER_DOMAIN_CONFLICT");domains.add(d)}
      if(r.phase==="CLOSED")check(id(r.closeProofRef),"RECEIVER_CLOSE_PROOF");
    }
    return s;
  }
  function bind(intent,descriptor,coordinatorRef,now){
    check(id(coordinatorRef)&&nat(now)&&descriptor?.kind==="CONTROLLED_DESCRIPTOR","RECEIVER_DESCRIPTOR");
    const profile=ports?.registry?.server?.({serverId:intent.serverId,environment:intent.environment});
    const i=c.intent(intent,profile),e=c.executor(ports?.registry?.executor?.(descriptor.executorId));
    check(e.capabilityStatus==="SUPPORTED"&&e.observedAt<=now&&e.validUntil>now&&e.allowedOperations.includes(i.operationType),"RECEIVER_EXECUTOR");
    const d=descriptor.inputs;
    check(descriptor.platform===e.platform&&descriptor.projectRef===e.projectRef&&descriptor.trustedJobRef===e.trustedJobRef&&d&&id(d.requestId)&&pos(d.coordinatorEpoch)&&pos(d.fence)&&id(d.authorityRevisionRef),"RECEIVER_DESCRIPTOR");
    const expected={operationId:i.operationId,requestId:d.requestId,intentFingerprint:i.intentFingerprint,serverId:i.serverId,environment:i.environment,targetRef:i.targetRef,operationType:i.operationType,profileRevision:i.profileRevision,policyRevision:i.policyRevision,coordinatorEpoch:d.coordinatorEpoch,fence:d.fence,authorityRevisionRef:d.authorityRevisionRef,...(i.releaseSha?{releaseSha:i.releaseSha}:{}),...(i.backupId?{backupId:i.backupId}:{}),...(i.incidentId?{incidentId:i.incidentId}:{})};
    check(c.digest(d)===c.digest(expected),"RECEIVER_INTENT_MISMATCH");
    return {...expected,coordinatorRef,executorId:e.executorId,platform:e.platform,projectRef:e.projectRef,trustedJobRef:e.trustedJobRef,conflictDomainRefs:i.conflictDomainRefs,initiatorRef:i.initiatorRef,mode:i.mode};
  }
  function current(binding,phase,now,receiverFence=null){
    const p=ports?.authority?.verifyCurrent?.(clone(binding),phase,now,receiverFence);
    check(p&&p.decision==="ALLOW"&&p.bindingDigest===c.digest(binding)&&p.authorityRevisionRef===binding.authorityRevisionRef&&pos(p.authorityEpoch)&&id(p.proofRef)&&nat(p.expiresAt)&&p.expiresAt>now&&p.receiverFence===receiverFence,"RECEIVER_AUTHORITY_DENIED");
    return p;
  }
  function transact(store,expected,now,fn){
    const before=validate(store.read());check(expected===before.revision&&nat(now)&&now>=before.lastAt,"RECEIVER_REVISION");
    const s=clone(before),v=fn(s);
    if(v.changed===false)return v.result;
    s.lastAt=now;s.revision++;check(nat(s.revision),"RECEIVER_REVISION");validate(s);
    check(store.compareAndSwap(expected,s)===true,"RECEIVER_CAS_UNCERTAIN");
    check(JSON.stringify(store.read())===JSON.stringify(s),"RECEIVER_READBACK_UNCERTAIN");
    return v.result;
  }
  function reserve(store,expected,now,{intent,descriptor,coordinatorRef}){
    const b=bind(intent,descriptor,coordinatorRef,now),digest=c.digest(b),a=current(b,"RESERVE",now);
    return transact(store,expected,now,s=>{
      const old=s.records.find(r=>r.binding.operationId===b.operationId||r.binding.requestId===b.requestId);
      if(old){check(old.bindingDigest===digest,"RECEIVER_ID_CONFLICT");return {changed:false,result:{kind:"ALREADY_RESERVED_LOOKUP_ONLY",receiverFence:old.receiverFence,phase:old.phase}}}
      check(s.records.length<64&&Number.isSafeInteger(s.nextFence+1),"RECEIVER_CAPACITY");
      check(!s.records.some(r=>live.has(r.phase)&&r.binding.conflictDomainRefs.some(d=>b.conflictDomainRefs.includes(d))),"RECEIVER_DOMAIN_BUSY");
      const r={binding:b,bindingDigest:digest,receiverFence:s.nextFence++,authorityEpoch:a.authorityEpoch,phase:"RESERVED",admittedAt:now,updatedAt:now,authorityProofRef:a.proofRef,closeProofRef:null};s.records.push(r);
      return {result:{kind:"CONTROLLED_RECEIVER_RESERVED",receiverFence:r.receiverFence,bindingDigest:digest}};
    });
  }
  function begin(store,expected,now,{operationId,bindingDigest,receiverFence}){
    return transact(store,expected,now,s=>{
      const r=s.records.find(x=>x.binding.operationId===operationId);
      check(r&&r.bindingDigest===bindingDigest&&r.receiverFence===receiverFence,"RECEIVER_STALE_FENCE");
      check(r.phase==="RESERVED","RECEIVER_RECONCILE_ONLY");
      // Re-read exact current registry/profile at effect boundary, not just admission.
      const profile=c.server(ports?.registry?.server?.({serverId:r.binding.serverId,environment:r.binding.environment}));
      const e=c.executor(ports?.registry?.executor?.(r.binding.executorId));
      check(profile.profileRevision===r.binding.profileRevision&&profile.allowedTargetRefs.includes(r.binding.targetRef)&&profile.capabilities[r.binding.operationType]==="SUPPORTED"&&c.digest(profile.conflictDomainRefs)===c.digest(r.binding.conflictDomainRefs)&&e.platform===r.binding.platform&&e.projectRef===r.binding.projectRef&&e.trustedJobRef===r.binding.trustedJobRef&&e.capabilityStatus==="SUPPORTED"&&e.allowedOperations.includes(r.binding.operationType)&&e.observedAt<=now&&e.validUntil>now,"RECEIVER_PROFILE_CHANGED");
      const a=current(r.binding,"BEGIN_EFFECT",now,receiverFence);
      check(a.authorityEpoch===r.authorityEpoch,"RECEIVER_AUTHORITY_CHANGED");
      r.phase="EFFECT_RESERVED";r.updatedAt=now;r.authorityProofRef=a.proofRef;
      return {result:{kind:"CONTROLLED_EFFECT_RESERVED",receiverFence,bindingDigest}};
    });
  }
  function unknown(store,expected,now,{operationId,bindingDigest,receiverFence}){
    return transact(store,expected,now,s=>{
      const r=s.records.find(x=>x.binding.operationId===operationId);
      check(r&&r.bindingDigest===bindingDigest&&r.receiverFence===receiverFence,"RECEIVER_STALE_FENCE");
      check(live.has(r.phase),"RECEIVER_CLOSED");
      if(r.phase==="UNKNOWN")return {changed:false,result:{kind:"RECONCILE_ONLY"}};
      r.phase="UNKNOWN";r.updatedAt=now;return {result:{kind:"RECONCILE_ONLY"}};
    });
  }
  function close(store,expected,now,{operationId,bindingDigest,receiverFence,receiptRef}){
    return transact(store,expected,now,s=>{
      const r=s.records.find(x=>x.binding.operationId===operationId);
      check(r&&r.bindingDigest===bindingDigest&&r.receiverFence===receiverFence&&id(receiptRef),"RECEIVER_STALE_FENCE");
      const p=ports?.evidence?.verifyClosure?.(clone(r),receiptRef,now);
      check(p&&p.bindingDigest===bindingDigest&&p.receiverFence===receiverFence&&p.receiptRef===receiptRef&&p.noFurtherEffect===true&&p.receiverFenceClosed===true&&id(p.proofRef),"RECEIVER_CLOSURE_REQUIRED");
      if(r.phase==="CLOSED"){check(r.closeProofRef===p.proofRef,"RECEIVER_CLOSURE_CONFLICT");return {changed:false,result:{kind:"CLOSED"}}}
      check(live.has(r.phase),"RECEIVER_CLOSED");r.phase="CLOSED";r.updatedAt=now;r.closeProofRef=p.proofRef;return {result:{kind:"CLOSED"}};
    });
  }
  function lookup(store,operationId){const s=validate(store.read()),r=s.records.find(r=>r.binding.operationId===operationId);return r?{kind:"FOUND",record:clone(r)}:{kind:"NOT_FOUND_UNPROVEN"}}
  return {empty,validate,reserve,begin,unknown,close,lookup};
}
