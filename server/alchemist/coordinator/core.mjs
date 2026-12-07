/** GAS7 portable coordinator kernel. No IO, secrets, live authority or deployment. */
export function createCoordinatorCore({cf1Controlled=false}={}) {
  const OPS = new Set(["backup.tick","backup.create","backup.verify","backup.restore-test","backup.maintenance","recovery.redeploy","recovery.restore","recovery.failover","recovery.activate-release","release.update"]);
  // Only the isolated CF1 aggregate opts into planned work; legacy entry stays unchanged.
  if(cf1Controlled===true) for(const op of ["planned.update","planned.test","planned.maintenance"]) OPS.add(op);
  const FINAL = new Set(["PASS","FAIL",...(cf1Controlled?["NOT_EXECUTED","REJECTED","CANCELLED_REMOTE"]:[])]);
  const MAY_HAVE_SENT = new Set(["CLAIMED","DISPATCHED","UNKNOWN"]);
  const ACTIVE = new Set(["PREPARED",...MAY_HAVE_SENT]);
  const STAGES = new Set(["ACCEPTED","QUEUED","RUNNING","WAITING","COMPLETED_UNVERIFIED"]);
  const FAIL = code => { throw new Error(code); };
  const id = (v, max=96) => typeof v==="string" && v.length<=max && /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(v);
  const time = v => Number.isSafeInteger(v) && v>=0;
  const obj = v => v!==null && typeof v==="object" && !Array.isArray(v);
  const copy = v => JSON.parse(JSON.stringify(v));
  const scope = v => obj(v) && id(v.serverId) && id(v.environment);
  const sameScope = (a,b) => scope(a) && scope(b) && a.serverId===b.serverId && a.environment===b.environment;
  const hash = v => typeof v==="string" && /^[a-f0-9]{64}$/.test(v);
  const commit = v => typeof v==="string" && /^[a-f0-9]{40}$/.test(v);
  const emptyState = () => ({version:1,revision:0,nextFence:1,jobs:[]});
  function stateOK(s) {
    if (!obj(s)||s.version!==1||!time(s.revision)||!Number.isSafeInteger(s.nextFence)||s.nextFence<1||!Array.isArray(s.jobs)) FAIL("INVALID_STATE");
    const keys=new Set(), active=[];
    for (const j of s.jobs) {
      if(!obj(j)||!scope(j.request)||!id(j.request.requestId)||!OPS.has(j.request.operation)||j.id!==key(j.request)||keys.has(j.id)||!(["QUEUED","PREPARED","CLAIMED","DISPATCHED","UNKNOWN","CANCELLED"].includes(j.status)||FINAL.has(j.status))||!Number.isSafeInteger(j.policyRevision)||j.policyRevision<1) FAIL("INVALID_STATE_JOB");
      keys.add(j.id);
      if(j.fence!==null && (!Number.isSafeInteger(j.fence)||j.fence<1||j.fence>=s.nextFence)) FAIL("INVALID_STATE_FENCE");
      if(ACTIVE.has(j.status)){if(j.fence===null||active.some(a=>sameScope(a,j.request))) FAIL("INVALID_STATE_ACTIVE");active.push(j.request);}
    }
  }
  function key(r){return r.serverId+":"+r.environment+":"+r.requestId;}
  // Native provider intent/receipt are persisted in the existing queue, not a second store.
  const uuid=v=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);
  const uuid7=v=>uuid(v)&&v[14]==='7'&&/[89ab]/.test(v[19]);
  const generation=v=>typeof v==='string'&&/^(0|[1-9][0-9]{0,19})$/.test(v);
  const greater=(a,b)=>generation(a)&&generation(b)&&(a.length>b.length||(a.length===b.length&&a>b));
  const exact=(v,k)=>obj(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.prototype.hasOwnProperty.call(v,x));
  function normalizeNativeIntent(n,r){
    const keys=['action','requestId','projectId','environmentId','serviceId','expectedGeneration','commitSha','releaseId'];
    if(!exact(n,keys)||!['recovery.redeploy','recovery.activate-release','release.update'].includes(n.action)||
      n.action!==r.operation||!uuid7(n.requestId)||n.requestId!==r.requestId||
      ![n.projectId,n.environmentId,n.serviceId].every(uuid)||!generation(n.expectedGeneration)||
      !commit(n.commitSha)||n.commitSha!==r.releaseSha||r.backupId!==undefined||
      (n.action==='recovery.activate-release'?!uuid(n.releaseId):n.releaseId!==null))FAIL('NATIVE_INTENT_INVALID');
    return Object.fromEntries(keys.map(k=>[k,n[k]]));
  }
  function normalizeNativeReceipt(v,r){
    const keys=['kind','operationId','generation','deploymentId','releaseId','commitSha'],n=r.nativeIntent;
    if(!n||!exact(v,keys)||v.kind!=='ACCEPTED'||!uuid(v.operationId)||
      !greater(v.generation,n.expectedGeneration)||!uuid(v.deploymentId)||
      v.releaseId!==n.releaseId||v.commitSha!==n.commitSha)FAIL('NATIVE_RECEIPT_INVALID');
    return Object.fromEntries(keys.map(k=>[k,v[k]]));
  }
  function normalizeRequest(r) {
    const fields=["version","requestId","serverId","environment","operation","targetRef","releaseSha","backupId","incidentId","nativeIntent"];
    if(!obj(r)||Object.keys(r).some(k=>!fields.includes(k))||r.version!==1||!scope(r)||!id(r.requestId)||!OPS.has(r.operation)) FAIL("INVALID_REQUEST");
    for(const k of ["targetRef","incidentId"]) if(r[k]!==undefined&&!id(r[k])) FAIL("INVALID_REQUEST");
    if(r.releaseSha!==undefined&&!commit(r.releaseSha)) FAIL("INVALID_RELEASE");
    if(r.backupId!==undefined&&!hash(r.backupId?.startsWith?.("backup-")?r.backupId.slice(7):null)) FAIL("INVALID_BACKUP_ID");
    const isRecovery=r.operation.startsWith("recovery.")||r.operation==="release.update";
    if(isRecovery&&(!r.targetRef||!r.incidentId)) FAIL("RECOVERY_TARGET_REQUIRED");
    if(["recovery.redeploy","release.update"].includes(r.operation)&&!r.releaseSha) FAIL("RELEASE_REQUIRED");
    if(["recovery.restore","backup.verify","backup.restore-test","backup.maintenance"].includes(r.operation)&&!r.backupId) FAIL("BACKUP_REQUIRED");
    if(!isRecovery&&(r.targetRef!==undefined||r.incidentId!==undefined||r.releaseSha!==undefined)) FAIL("UNEXPECTED_RECOVERY_FIELDS");
    if(["backup.tick","backup.create","recovery.redeploy"].includes(r.operation)&&r.backupId!==undefined) FAIL("UNEXPECTED_BACKUP");
    if(["recovery.activate-release","release.update"].includes(r.operation)&&r.nativeIntent===undefined)FAIL("NATIVE_INTENT_REQUIRED");
    const normalized=Object.fromEntries(fields.filter(k=>r[k]!==undefined).map(k=>[k,r[k]]));
    if(r.nativeIntent!==undefined)normalized.nativeIntent=normalizeNativeIntent(r.nativeIntent,r);
    return normalized;
  }
  function authorityOK(a,r,now) {
    if(!obj(a)||a.verified!==true||!sameScope(a,r)||a.operation!==r.operation||a.requestId!==r.requestId||!id(a.principalRef)||!time(a.expiresAt)||a.expiresAt<=now||!Number.isSafeInteger(a.policyRevision)||a.policyRevision<1) FAIL("AUTHORITY_REQUIRED");
    if(a.mode==="MANUAL"){if(!["OWNER","ADMIN"].includes(a.role)) FAIL("ROLE_DENIED");}
    else if(a.mode==="AUTO"){if(a.policyAdmitted!==true) FAIL("AUTO_POLICY_REQUIRED");}
    else FAIL("MODE_DENIED");
    if(r.nativeIntent&&(a.mode!=="MANUAL"||a.role!=="OWNER"||JSON.stringify(a.nativeIntent)!==JSON.stringify(r.nativeIntent)))FAIL("NATIVE_OWNER_REQUIRED");
    // All fields on this object are produced by a trusted admission adapter, never request JSON.
    if((r.operation.startsWith("recovery.")||r.operation==="release.update")&&(a.recoveryAdmitted!==true||a.targetRef!==r.targetRef||a.incidentId!==r.incidentId||a.releaseSha!==r.releaseSha||a.backupId!==r.backupId)) FAIL("RECOVERY_POLICY_REQUIRED");
  }
  function planDue(projections,now,limit=20) {
    if(!Array.isArray(projections)||!time(now)||!Number.isSafeInteger(limit)||limit<1||limit>100) FAIL("INVALID_SCHEDULE");
    const due=[],alerts=[],seen=new Set();
    for(const p of projections){
      if(!scope(p)||!id(p.scheduleId,48)||p.operation!=="backup.tick"||!time(p.dueAt)||!time(p.deadlineAt)||p.deadlineAt<p.dueAt||!time(p.validUntil)||!Number.isSafeInteger(p.policyRevision)||p.policyRevision<1) FAIL("INVALID_PROJECTION");
      const r=normalizeRequest({version:1,requestId:"sch-"+p.scheduleId+"-"+p.dueAt,serverId:p.serverId,environment:p.environment,operation:p.operation});
      const k=key(r);if(seen.has(k)) FAIL("DUPLICATE_PROJECTION");seen.add(k);
      if(p.validUntil<=now){alerts.push({jobId:k,code:"PROJECTION_STALE"});continue;}
      if(p.dueAt>now)continue;
      if(p.deadlineAt<now)alerts.push({jobId:k,code:"DEADLINE_MISSED"});
      due.push({request:r,policyRevision:p.policyRevision,dueAt:p.dueAt,deadlineAt:p.deadlineAt});
    }
    due.sort((a,b)=>a.deadlineAt-b.deadlineAt||a.dueAt-b.dueAt||(key(a.request)<key(b.request)?-1:key(a.request)>key(b.request)?1:0));
    return {due:due.slice(0,limit),alerts,deferred:Math.max(0,due.length-limit)};
  }
  function transition(state,event,ctx) {
    stateOK(state);
    if(!obj(event)||!obj(ctx)||!time(ctx.now)||ctx.expectedRevision!==state.revision) FAIL("REVISION_CONFLICT");
    const s=copy(state), now=ctx.now;
    function done(result,changed=true){if(changed){if(!Number.isSafeInteger(s.revision+1))FAIL("REVISION_EXHAUSTED");s.revision++;}return {state:changed?s:copy(state),result:copy(result),changed};}
    if(event.type==="ENQUEUE"){
      const r=normalizeRequest(event.request),a=ctx.authority;authorityOK(a,r,now);
      const old=s.jobs.find(j=>j.id===key(r));
      if(old){if(JSON.stringify(old.request)!==JSON.stringify(r)||old.principalRef!==a.principalRef||old.mode!==a.mode) FAIL("IDEMPOTENCY_CONFLICT");return done(old,false);}
      const j={id:key(r),request:r,mode:a.mode,principalRef:a.principalRef,policyRevision:a.policyRevision,status:"QUEUED",createdAt:now,updatedAt:now,fence:null,runRef:null,receipt:null,nextCheckAt:null,pollCount:0,remoteStage:null};
      if(r.nativeIntent)j.providerReceipt=null;
      s.jobs.push(j);return done(j);
    }
    // The following transition calls are internal to the trusted coordinator.
    // The execution adapter must check authorization, not accept this flag from a client.
    if(ctx.internalVerified!==true) FAIL("INTERNAL_REQUIRED");
    const j=s.jobs.find(x=>x.id===event.jobId);if(!j)FAIL("JOB_NOT_FOUND");
    if(event.type==="CLAIM"){
      if(j.status!=="QUEUED")FAIL("NOT_QUEUED");
      const a=ctx.executionGrant;
      if(!obj(a)||a.verified!==true||a.jobId!==j.id||a.policyRevision!==j.policyRevision||!time(a.expiresAt)||a.expiresAt<=now) FAIL("EXECUTION_RECHECK_REQUIRED");
      if(s.jobs.some(x=>x.id!==j.id&&sameScope(x.request,j.request)&&ACTIVE.has(x.status))) FAIL("SERVER_BUSY_OR_UNKNOWN");
      if(!Number.isSafeInteger(s.nextFence+1))FAIL("FENCE_EXHAUSTED");
      j.fence=s.nextFence++;j.status="PREPARED";j.updatedAt=now;
      if(!time(now+60000))FAIL("CLOCK_RANGE");j.nextCheckAt=now+60000;return done(j);
    }
    if(event.type==="CANCEL_QUEUED"){
      if(j.status!=="QUEUED")FAIL("NOT_QUEUED");j.status="CANCELLED";j.updatedAt=now;return done(j);
    }
    if(j.fence===null||event.fence!==j.fence)FAIL("STALE_FENCE");
    if(event.type==="BEGIN_SEND"){
      const a=ctx.executionGrant;
      if(j.status!=="PREPARED"||j.nextCheckAt<=now)FAIL("PREPARATION_EXPIRED");
      if(!obj(a)||a.verified!==true||a.jobId!==j.id||a.policyRevision!==j.policyRevision||!time(a.expiresAt)||a.expiresAt<=now)FAIL("EXECUTION_RECHECK_REQUIRED");
      if(!time(now+60000))FAIL("CLOCK_RANGE");
      // This committed transition is the only permission to initiate remote IO.
      j.status="CLAIMED";j.updatedAt=now;j.nextCheckAt=now+60000;return done(j);
    }
    if(event.type==="REQUEUE_PREPARED"){
      if(j.status!=="PREPARED"||j.nextCheckAt>now)FAIL("PREPARATION_NOT_EXPIRED");
      // No send permit was committed. A paused old worker cannot start with its old fence.
      j.status="QUEUED";j.fence=null;j.nextCheckAt=null;j.pollCount=0;j.updatedAt=now;
      return done(j);
    }
    if(event.type==="POLL_RESERVE"){
      if(!MAY_HAVE_SENT.has(j.status)||!time(j.nextCheckAt)||j.nextCheckAt>now)FAIL("POLL_NOT_DUE");
      if(!Number.isSafeInteger(j.pollCount+1))FAIL("POLL_COUNT_EXHAUSTED");
      // Persist next attempt before read-only IO. No tight poll or duplicate wake on restart.
      const delay=Math.min(3600000,300000*Math.pow(2,Math.min(j.pollCount,4)));
      if(!time(now+delay))FAIL("CLOCK_RANGE");
      j.pollCount++;j.nextCheckAt=now+delay;return done(j);
    }
    if(event.type==="OBSERVED"){
      if(j.request.nativeIntent&&!j.providerReceipt)FAIL("NATIVE_RECEIPT_REQUIRED");
      const p=ctx.verifiedObservation;
      if(!MAY_HAVE_SENT.has(j.status)||!obj(p)||p.verified!==true||p.jobId!==j.id||p.fence!==j.fence||p.runRef!==event.runRef||p.stage!==event.stage||!id(event.runRef,128)||!STAGES.has(event.stage)||(j.runRef!==null&&j.runRef!==event.runRef))FAIL("VERIFIED_OBSERVATION_REQUIRED");
      if(j.status==="DISPATCHED"&&j.runRef===event.runRef&&j.remoteStage===event.stage)return done(j,false);
      j.runRef=event.runRef;j.remoteStage=event.stage;j.status="DISPATCHED";j.updatedAt=now;
      return done(j);
    }
    if(event.type==="ABORT_UNSENT_NATIVE"){
      const p=ctx.verifiedNoSend;
      if(j.status!=="CLAIMED"||!j.request.nativeIntent||j.providerReceipt!==null||j.runRef!==null||
        p?.verified!==true||p.jobId!==j.id||p.fence!==j.fence||p.reason!=="COMMON_EFFECT_BUSY_BEFORE_SEND")FAIL("NATIVE_NO_SEND_PROOF_REQUIRED");
      j.status="CANCELLED";j.fence=null;j.nextCheckAt=null;j.pollCount=0;j.remoteStage=null;j.updatedAt=now;return done(j);
    }
    if(event.type==="RECONCILE_NATIVE"){
      const p=ctx.verifiedNativeReceipt;
      if(!["CLAIMED","UNKNOWN"].includes(j.status)||!j.request.nativeIntent||j.providerReceipt!==null||j.runRef!==null||
        p?.verified!==true||p.jobId!==j.id||p.fence!==j.fence||!id(p.correlationRef,128))FAIL("NATIVE_CORRELATION_REQUIRED");
      const native=normalizeNativeReceipt(event.providerReceipt,j.request);
      if(JSON.stringify(native)!==JSON.stringify(p.providerReceipt))FAIL("NATIVE_CORRELATION_REQUIRED");
      j.providerReceipt=native;j.runRef=native.operationId;j.status="DISPATCHED";j.remoteStage="ACCEPTED";j.updatedAt=now;return done(j);
    }
    if(event.type==="DISPATCHED"){
      let native=null;
      if(j.request.nativeIntent){
        native=normalizeNativeReceipt(event.providerReceipt,j.request);
        if(native.operationId!==event.runRef)FAIL("NATIVE_RECEIPT_INVALID");
      }else if(event.providerReceipt!==undefined)FAIL("UNEXPECTED_NATIVE_RECEIPT");
      if(j.status==="DISPATCHED"&&j.runRef===event.runRef){
        if(native&&JSON.stringify(native)!==JSON.stringify(j.providerReceipt))FAIL("RECEIPT_CONFLICT");
        return done(j,false);
      }
      if(j.status!=="CLAIMED"||!id(event.runRef,128))FAIL("DISPATCH_STATE");
      if(native)j.providerReceipt=native;
      j.runRef=event.runRef;j.status="DISPATCHED";j.remoteStage="ACCEPTED";j.updatedAt=now;return done(j);
    }
    if(event.type==="UNKNOWN"){
      if(j.status==="UNKNOWN")return done(j,false);
      if(!MAY_HAVE_SENT.has(j.status))FAIL("NOT_ACTIVE");
      j.status="UNKNOWN";j.updatedAt=now;return done(j);
    }
    if(event.type==="RESOLVE"){
      const v=event.receipt;
      if(j.request.nativeIntent&&(!j.providerReceipt||v?.runRef!==j.providerReceipt.operationId))FAIL("NATIVE_RECEIPT_REQUIRED");
      // verifiedReceipt is a separately verified observation, not an HTTP acceptance.
      const proof=ctx.verifiedReceipt;
      if(!obj(v)||!obj(proof)||proof.verified!==true||proof.receiptId!==v.receiptId||proof.jobId!==j.id||proof.fence!==j.fence||proof.status!==v.status||proof.runRef!==v.runRef||!id(v.receiptId,128)||v.jobId!==j.id||v.fence!==j.fence||v.operation!==j.request.operation||!sameScope(v,j.request)||!FINAL.has(v.status)||v.final!==true||proof.safeToRelease!==true||!id(v.runRef,128)||(j.runRef!==null&&v.runRef!==j.runRef))FAIL("FINAL_RECEIPT_REQUIRED");
      if(FINAL.has(j.status)){
        if(JSON.stringify(j.receipt)!==JSON.stringify(v))FAIL("RECEIPT_CONFLICT");
        return done(j,false);
      }
      if(!MAY_HAVE_SENT.has(j.status))FAIL("NOT_ACTIVE");
      if(!["PASS","FAIL"].includes(v.status)&&proof.noFurtherEffect!==true)FAIL("NONEXECUTION_PROOF_REQUIRED");
      j.runRef=v.runRef;j.receipt=copy(v);j.status=v.status;j.updatedAt=now;j.nextCheckAt=null;j.remoteStage=null;return done(j);
    }
    FAIL("UNKNOWN_EVENT");
  }
  return {emptyState,normalizeRequest,normalizeNativeReceipt,planDue,transition,validateState:stateOK};
}
