// CF1-F controlled recovery policy. No runtime wiring, network or execution permission.
export function createRecoveryPolicy() {
  const MIN=60000, HOUR=60*MIN;
  const fail=c=>{throw Error(c)};
  const nat=n=>Number.isSafeInteger(n)&&n>=0;
  const id=s=>typeof s==="string"&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(s);
  const sha=s=>typeof s==="string"&&/^[a-f0-9]{40}$/.test(s);
  const copy=x=>JSON.parse(JSON.stringify(x));
  const add=(a,b)=>{if(!nat(a)||!nat(b)||!nat(a+b))fail("TIME_RANGE");return a+b};
  const defaults=()=>({version:1,policyRevision:1,timezone:"UTC+03:00",fastStartMinute:300,fastEndMinute:660,fastWaitMinutes:5,slowWaitMinutes:45,notificationMinutes:15,maxAttempts:3,retryMinutes:120});
  function policy(p){
    const d=defaults();
    if(!p||Object.keys(p).length!==Object.keys(d).length||Object.keys(d).some(k=>!Object.hasOwn(p,k))||p.version!==1||!nat(p.policyRevision)||p.policyRevision<1||p.timezone!==d.timezone||!nat(p.fastStartMinute)||p.fastStartMinute>=1440||!nat(p.fastEndMinute)||p.fastEndMinute>=1440||p.fastStartMinute===p.fastEndMinute||![p.fastWaitMinutes,p.slowWaitMinutes].every(n=>nat(n)&&n>=1&&n<=1440)||p.notificationMinutes!==15||p.maxAttempts!==3||p.retryMinutes!==120)fail("INVALID_POLICY");
    return Object.fromEntries(Object.keys(d).map(k=>[k,p[k]]));
  }
  function waitMinutes(at,p=defaults()){
    p=policy(p);if(!nat(at))fail("INVALID_CLOCK");
    const m=(Math.floor(at/MIN)%1440+180)%1440;
    const fast=p.fastStartMinute<p.fastEndMinute?m>=p.fastStartMinute&&m<p.fastEndMinute:m>=p.fastStartMinute||m<p.fastEndMinute;
    return fast?p.fastWaitMinutes:p.slowWaitMinutes;
  }
  function createIncident(scope,proposalAt,p=defaults()){
    if(!scope||!["incidentId","serverId","environment","targetRef"].every(k=>id(scope[k]))||scope.incidentId.length>80||!sha(scope.releaseSha)||!nat(proposalAt))fail("INVALID_INCIDENT");
    p=policy(p);
    return {version:1,revision:0,scope:Object.fromEntries(["incidentId","serverId","environment","targetRef","releaseSha"].map(k=>[k,scope[k]])),policy:p,proposalAt,windowMinutes:waitMinutes(proposalAt,p),notificationDeadline:add(proposalAt,p.notificationMinutes*MIN),deliveredAt:null,phase:"NOTIFYING",nextAt:add(proposalAt,p.notificationMinutes*MIN),attempts:[],hold:false,cancel:false,lastAt:proposalAt,history:[{kind:"INCIDENT_CONFIRMED",at:proposalAt},{kind:"DIAGNOSIS_CONFIRMED",at:proposalAt},{kind:"PROPOSAL",at:proposalAt}]};
  }
  function current(s){return s.attempts.at(-1)}
  function ensure(s,now,expectedRevision){
    if(!s||s.version!==1||!nat(now)||now<s.lastAt||s.revision!==expectedRevision||!Array.isArray(s.attempts)||s.attempts.length>3||!Array.isArray(s.history))fail("STATE_OR_REVISION");
    policy(s.policy);
  }
  function record(s,kind,now,extra={}){
    s.history.push({kind,at:now,...extra});
    s.lastAt=now;s.revision=add(s.revision,1);return s;
  }
  function scopeMatches(s,x){return x&&Object.keys(s.scope).every(k=>s.scope[k]===x[k])}
  // All proof inputs are internal outputs of future trusted ports, not wire fields.
  // This function returns a candidate for admission, never an execution grant.
  function evaluate(s,now,diagnosis){
    ensure(s,now,s.revision);
    if(["RESOLVED","EXHAUSTED","CANCELLED"].includes(s.phase))return {kind:"STOP",reason:s.phase};
    // A hold/cancel stops new mutations, never read-only reconciliation of an existing send.
    if(["ATTEMPT_ACTIVE","UNKNOWN"].includes(s.phase))return {kind:"RECONCILE_ONLY"};
    if(s.hold||s.cancel)return {kind:"HOLD",reason:"OPERATOR"};
    if(!nat(s.nextAt)||now<s.nextAt)return {kind:"WAIT",at:s.nextAt};
    if(!scopeMatches(s,diagnosis)||!nat(diagnosis.observedAt)||!nat(diagnosis.validUntil)||diagnosis.observedAt<s.nextAt||diagnosis.observedAt>now||diagnosis.validUntil<=now)return {kind:"DIAGNOSE",reason:"FRESH_EVIDENCE_REQUIRED"};
    if(diagnosis.classification==="HEALTHY")return {kind:"RESOLVE"};
    if(diagnosis.classification!=="CONFIRMED_REDEPLOY_SAFE")return {kind:"HOLD",reason:"UNSAFE_OR_UNKNOWN"};
    if(s.attempts.length>=s.policy.maxAttempts)return {kind:"STOP",reason:"EXHAUSTED"};
    return {kind:"CANDIDATE_ONLY",attempt:s.attempts.length+1,operationId:s.scope.incidentId+"-attempt-"+(s.attempts.length+1),operationType:"recovery.redeploy",scope:copy(s.scope),policyRevision:s.policy.policyRevision};
  }
  // Controlled internal transitions only. No ingress, dispatch, token or IAM.
  function transition(state,event,now,expectedRevision,verified={}){
    ensure(state,now,expectedRevision);
    const s=copy(state),a=current(s);
    if(!event||typeof event.kind!=="string")fail("INVALID_EVENT");
    if(event.kind==="NOTIFICATION"){
      if(!["PUBLISHED","DELIVERED","FAILED","ATTEMPTED","READ"].includes(event.status)||!id(event.noticeId))fail("INVALID_NOTICE");
      if(event.status==="DELIVERED"&&verified.noticeId!==event.noticeId)fail("NOTICE_PROOF_REQUIRED");
      if(event.status==="DELIVERED"&&event.noticeId==="proposal"&&s.phase==="NOTIFYING"&&s.deliveredAt===null&&now<=s.notificationDeadline){
        s.deliveredAt=now;s.phase="WAIT_OPERATOR";s.nextAt=add(now,s.windowMinutes*MIN);
      }
      return record(s,"NOTIFICATION_"+event.status,now,{noticeId:event.noticeId});
    }
    if(["HOLD","CANCEL","RESUME","TAKE_CONTROL","POSTPONE","EXECUTE_NOW"].includes(event.kind)){
      if(verified.operatorDecision!==event.kind||!scopeMatches(s,verified.scope))fail("OPERATOR_PROOF_REQUIRED");
      if(["RESOLVED","EXHAUSTED","CANCELLED"].includes(s.phase))fail("TERMINAL");
      if(event.kind==="HOLD"||event.kind==="TAKE_CONTROL")s.hold=true;
      if(event.kind==="CANCEL"){s.cancel=true;if(!["ATTEMPT_ACTIVE","UNKNOWN"].includes(s.phase)){s.phase="CANCELLED";s.nextAt=null;}}
      if(event.kind==="RESUME"){if(s.cancel)fail("CANCELLED");s.hold=false;}
      if(event.kind==="POSTPONE"||event.kind==="EXECUTE_NOW"){
        if(s.cancel||["ATTEMPT_ACTIVE","UNKNOWN"].includes(s.phase))fail("OPERATOR_ACTIVE_OR_CANCELLED");
        if(event.kind==="POSTPONE"){
          if(!nat(event.until)||event.until<=now||event.until<(s.nextAt??now)||verified.until!==event.until)fail("POSTPONE_PROOF_REQUIRED");
          s.nextAt=event.until;
        }else{
          // Direct owner instruction may skip the initial window, not shorten
          // the approved two-hour automatic retry interval.
          if(s.attempts.length>0&&now<(s.nextAt??now))fail("RETRY_INTERVAL_REQUIRED");
          s.nextAt=now;
        }
        s.phase="WAIT_OPERATOR";s.hold=false;
      }
      return record(s,"OPERATOR_"+event.kind,now,{nextAt:s.nextAt});
    }
    if(event.kind==="RESOLVE_HEALTHY"){
      if(evaluate(s,now,verified.diagnosis).kind!=="RESOLVE")fail("HEALTH_PROOF_REQUIRED");
      s.phase="RESOLVED";s.nextAt=null;return record(s,"INCIDENT_RESOLVED",now);
    }
    if(event.kind==="ADMITTED_ATTEMPT"){
      const c=evaluate(s,now,verified.diagnosis);
      // A separate external atomic admission must already be committed; this
      // transition is bookkeeping, not a way to create an execution permit.
      if(c.kind!=="CANDIDATE_ONLY"||event.operationId!==c.operationId||verified.admission?.operationId!==c.operationId||!scopeMatches(s,verified.admission?.scope)||verified.admission?.policyRevision!==s.policy.policyRevision||!id(verified.admission?.proofRef))fail("ADMISSION_REQUIRED");
      s.attempts.push({number:c.attempt,operationId:c.operationId,admissionProofRef:verified.admission.proofRef,startedAt:now,finishedAt:null,outcome:null});
      s.phase="ATTEMPT_ACTIVE";s.nextAt=null;
      return record(s,"ATTEMPT_STARTED",now,{attempt:c.attempt,operationId:c.operationId});
    }
    if(event.kind==="OUTCOME_UNKNOWN"){
      if(s.phase!=="ATTEMPT_ACTIVE"||a?.operationId!==event.operationId)fail("ATTEMPT_MISMATCH");
      s.phase="UNKNOWN";s.nextAt=null;return record(s,"ATTEMPT_UNKNOWN",now,{attempt:a.number});
    }
    if(event.kind==="FINAL"){
      const p=verified.finalReceipt;
      if(!["ATTEMPT_ACTIVE","UNKNOWN"].includes(s.phase)||!a||a.operationId!==event.operationId||!scopeMatches(s,p?.scope)||p.operationId!==a.operationId||!id(p.receiptId)||!id(p.safeReleaseProofRef)||!nat(p.completedAt)||p.completedAt<a.startedAt||p.completedAt>now||!["PASS","FAIL","NOT_EXECUTED","REJECTED","CANCELLED"].includes(p.outcome)||p.outcome!==event.outcome)fail("FINAL_SAFE_RECEIPT_REQUIRED");
      a.finishedAt=p.completedAt;a.outcome=p.outcome;a.receiptId=p.receiptId;
      if(p.outcome==="PASS"){s.phase="RESOLVED";s.nextAt=null;}
      else if(s.cancel||p.outcome==="CANCELLED"){s.phase="CANCELLED";s.nextAt=null;}
      else if(s.attempts.length>=s.policy.maxAttempts){s.phase="EXHAUSTED";s.nextAt=null;}
      else{s.phase="RETRY_WAIT";s.nextAt=add(p.completedAt,s.policy.retryMinutes*MIN);if(p.outcome==="REJECTED")s.hold=true;}
      record(s,"ATTEMPT_RESULT",now,{attempt:a.number,outcome:a.outcome,nextAt:s.nextAt});
      if(s.phase==="RESOLVED"||s.phase==="EXHAUSTED"||s.phase==="CANCELLED")s.history.push({kind:"INCIDENT_"+s.phase,at:now});
      return s;
    }
    fail("UNKNOWN_EVENT");
  }
  return {defaults,policy,waitMinutes,createIncident,evaluate,transition};
}
