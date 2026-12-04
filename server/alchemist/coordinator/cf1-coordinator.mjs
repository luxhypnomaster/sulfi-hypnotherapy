// Portable controlled CF1 aggregate; no live ingress/dispatch or default authority.
export function createCf1Coordinator({contract:c,core,policy,diagnostics,journal,planner,schedule,notices,ports,profiles,executors,recoveryPolicy=policy.defaults(),coordinatorEpoch=1}){
  const fail=k=>{throw Error(k)},check=(ok,k)=>{if(!ok)fail(k)},copy=x=>JSON.parse(JSON.stringify(x));
  const nat=x=>Number.isSafeInteger(x)&&x>=0, pos=x=>nat(x)&&x>0, id=x=>typeof x==="string"&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(x);
  const active=new Set(["PREPARED","CLAIMED","DISPATCHED","UNKNOWN"]),sent=new Set(["CLAIMED","DISPATCHED","UNKNOWN"]),terminal=new Set(["PASS","FAIL","CANCELLED","NOT_EXECUTED","REJECTED","CANCELLED_REMOTE"]),remoteFinal=new Set(["PASS","FAIL","NOT_EXECUTED","REJECTED","CANCELLED_REMOTE"]);
  const rank={ACCEPTED:0,QUEUED:1,RUNNING:2,WAITING:2,COMPLETED_UNVERIFIED:3};
  const profileList=profiles.map(c.server),executorList=executors.map(c.executor),configuredPolicy=policy.policy(recoveryPolicy);
  check(pos(coordinatorEpoch)&&new Set(profileList.map(p=>p.serverId+":"+p.environment)).size===profileList.length&&new Set(executorList.map(e=>e.executorId)).size===executorList.length,"REGISTRY_INVALID");
  const profile=x=>{const p=profileList.find(p=>c.sameScope(p,x));check(p,"PROFILE_UNKNOWN");return p};
  const executor=id=>{const e=executorList.find(e=>e.executorId===id);check(e,"EXECUTOR_UNKNOWN");return e};
  const findMeta=(s,id)=>{const m=s.intents.find(m=>m.intent.operationId===id);check(m,"OPERATION_UNKNOWN");return m};
  const findJob=(s,m)=>{const j=s.queue.jobs.find(j=>j.id===m.jobId);check(j,"JOB_UNKNOWN");return j};
  const incident=(s,ref)=>{const i=s.incidents.find(i=>i.ref===ref);check(i,"INCIDENT_UNKNOWN");return i};
  const incidentScopeEqual=(a,b)=>a&&b&&c.digest(a)===c.digest(b);
  const scopes=(s,m)=>s.intents.filter(n=>n!==m&&active.has(findJob(s,n).status)&&n.intent.conflictDomainRefs.some(d=>m.intent.conflictDomainRefs.includes(d)));
  function empty(){return {version:2,revision:0,lastAt:0,coordinatorEpoch,queue:core.emptyState(),intents:[],incidents:[],observations:[],events:[],replayAnchor:null,journal:journal.empty()}}
  function validate(s){
    check(s&&s.version===2&&nat(s.revision)&&nat(s.lastAt)&&s.coordinatorEpoch===coordinatorEpoch&&Array.isArray(s.intents)&&s.intents.length<=64&&Array.isArray(s.incidents)&&s.incidents.length<=32&&Array.isArray(s.observations)&&s.observations.length<=64&&Array.isArray(s.events)&&s.events.length<=256&&Array.isArray(s.queue?.jobs)&&s.queue.jobs.length===s.intents.length,"CF1_STATE");
    journal.verify(s.journal);core.validateState(s.queue);
    check(s.replayAnchor===null||(pos(s.replayAnchor?.generation)&&/^[a-f0-9]{64}$/.test(s.replayAnchor?.digest)&&id(s.replayAnchor?.proofRef)),"REPLAY_ANCHOR");
    check(s.events.every(e=>id(e.eventId)&&id(e.operationId)&&/^[a-f0-9]{64}$/.test(e.digest)&&/^[a-f0-9]{64}$/.test(e.sourceKey)&&pos(e.sequence)&&s.intents.some(m=>m.intent.operationId===e.operationId)),"REPLAY_RECORD");
    check(new Set(s.intents.map(m=>m.intent.operationId)).size===s.intents.length&&new Set(s.intents.map(m=>m.jobId)).size===s.intents.length&&new Set(s.incidents.map(i=>i.ref)).size===s.incidents.length&&new Set(s.events.map(e=>e.eventId)).size===s.events.length,"STATE_ID_CONFLICT");
    const requestIds=new Set(),fences=new Set();
    for(const m of s.intents){
      const j=findJob(s,m),i=m.intent,{intentFingerprint,...body}=i;
      check(c.digest(body)===intentFingerprint&&c.digest(request(i))===c.digest(j.request)&&j.policyRevision===i.policyRevision&&j.principalRef===i.initiatorRef&&j.mode===i.mode&&nat(j.createdAt)&&nat(j.updatedAt)&&j.updatedAt>=j.createdAt&&j.updatedAt<=s.lastAt,"STATE_BINDING");
      if(j.fence!==null){check(!fences.has(j.fence),"STATE_FENCE_CONFLICT");fences.add(j.fence)}
      if(active.has(j.status)){check(scopes(s,m).length===0&&id(m.executorId)&&id(m.authorityRevisionRef)&&nat(j.nextCheckAt),"STATE_DOMAIN_CONFLICT")}
      if(j.status==="PREPARED")check(m.sendAt===null&&m.requestId===null,"STATE_PREPARED");
      if(sent.has(j.status)||remoteFinal.has(j.status)){
        check(id(m.requestId)&&nat(m.sendAt)&&m.sendAt<=j.updatedAt&&id(m.executorId)&&!requestIds.has(m.requestId),"STATE_SEND");requestIds.add(m.requestId);
      }
      if(["QUEUED","CANCELLED"].includes(j.status))check(j.fence===null&&m.sendAt===null&&m.requestId===null,"STATE_UNSENT");
      if(remoteFinal.has(j.status)){const r=c.receipt(m.finalReceipt);check(r.operationId===i.operationId&&r.intentFingerprint===intentFingerprint&&r.fence===j.fence&&(r.outcome==="CANCELLED"?"CANCELLED_REMOTE":r.outcome)===j.status&&r.safeReleaseProofRef!==null&&j.receipt?.receiptId===r.receiptId,"STATE_FINAL")}
      if(m.incidentRef){const ir=incident(s,m.incidentRef);check(i.operationId===c.recoveryId(ir.state.scope,m.attempt)&&m.localAttemptId===ir.state.scope.incidentId+"-attempt-"+m.attempt,"STATE_INCIDENT_REF");}
      if(i.operationType==="backup.tick"&&i.mode==="AUTO"){
        check(m.scheduleBinding&&m.scheduleBinding.scope&&c.sameScope(m.scheduleBinding.scope,i)&&m.scheduleBinding.policyRevision===i.policyRevision&&m.scheduleBinding.dueAt===i.requestedAt&&i.operationId==="op-"+c.digest({kind:"backup",scope:m.scheduleBinding.scope,scheduleId:m.scheduleBinding.scheduleId,occurrenceKey:m.scheduleBinding.occurrenceKey}),"STATE_BACKUP_BINDING");
        c.occurrence(m.scheduleBinding);
      }else check(m.scheduleBinding===null,"STATE_BACKUP_BINDING");
    }
    for(const ir of s.incidents){
      check(ir.ref==="inc-"+c.digest({incidentId:ir.state.scope.incidentId,serverId:ir.state.scope.serverId,environment:ir.state.scope.environment})&&Array.isArray(ir.state.attempts)&&ir.state.attempts.length<=3&&ir.state.lastAt<=s.lastAt&&Array.isArray(ir.noticeSends)&&ir.noticeSends.length<=160,"STATE_INCIDENT");
      check(new Set(ir.noticeSends.map(x=>x.sendRef)).size===ir.noticeSends.length&&ir.noticeSends.every(x=>id(x.sendRef)&&id(x.noticeId)&&id(x.noticeRef)&&pos(x.number)&&x.number<=5&&nat(x.reservedAt)&&nat(x.deadlineAt)&&x.reservedAt<x.deadlineAt&&["RESERVED","UNKNOWN","FAILED","PUBLISHED","DELIVERED","READ","EXPIRED_UNCONFIRMED"].includes(x.status)),"STATE_NOTICE_SEND");
      for(const a of ir.state.attempts){const m=s.intents.find(m=>m.incidentRef===ir.ref&&m.localAttemptId===a.operationId);check(m&&nat(m.sendAt)&&m.sendAt===a.startedAt,"STATE_ATTEMPT");}
    }
    return s;
  }
  function auth(i,phase,now){
    const p=ports?.authority?.evaluate?.(copy(i),phase,now);
    check(p&&p.decision==="ALLOW"&&p.intentFingerprint===i.intentFingerprint&&p.principalRef===i.initiatorRef&&p.policyRevision===i.policyRevision&&p.coordinatorEpoch===coordinatorEpoch&&id(p.authorityRevisionRef)&&id(p.proofRef)&&nat(p.expiresAt)&&p.expiresAt>now&&(i.mode==="AUTO"||["OWNER","ADMIN"].includes(p.role)),"AUTHORITY_DENIED");
    return p;
  }
  function currentProfile(i){return c.intent(i,profile(i))}
  function request(i){
    if(i.operationType.startsWith("planned."))return {version:1,requestId:i.operationId,serverId:i.serverId,environment:i.environment,operation:i.operationType};
    return c.legacy(i);
  }
  function queueApply(s,event,ctx,now){
    const result=core.transition(s.queue,event,{...ctx,now,expectedRevision:s.queue.revision,internalVerified:true});s.queue=result.state;return result.result;
  }
  function grant(j,i,a){return {verified:true,jobId:j.id,policyRevision:i.policyRevision,expiresAt:a.expiresAt}}
  function verifiedDiagnosis(scope,now,notBefore){
    const p=profile(scope),probes=ports?.evidence?.verifiedProbes?.(copy(scope),p.verificationProfileRef,now,notBefore);
    check(Array.isArray(probes)&&probes.length<=32,"DIAGNOSTIC_PROOF_REQUIRED");
    const result=diagnostics.classify(probes,{targetRef:scope.targetRef,now,notBefore});
    const relevant=probes.filter(x=>diagnostics.requiredChecks.includes(x.probeId)&&x.targetRef===scope.targetRef&&x.observedAt>=notBefore&&x.observedAt<=now&&x.validUntil>now);
    return {...scope,...result,observedAt:relevant.length?Math.min(...relevant.map(x=>x.observedAt)):now,validUntil:relevant.length?Math.min(...relevant.map(x=>x.validUntil)):now};
  }
  function policyCandidate(i,now){const d=verifiedDiagnosis(i.state.scope,now,i.state.nextAt??now);return {diagnosis:d,candidate:policy.evaluate(i.state,now,d)}}
  function enqueue(s,i,now,incidentRef=null,attempt=null,localAttemptId=null,scheduleBinding=null){
    currentProfile(i);const a=auth(i,"ENQUEUE",now),old=s.intents.find(m=>m.intent.operationId===i.operationId);
    if(old){check(old.intent.intentFingerprint===i.intentFingerprint&&old.incidentRef===incidentRef&&old.attempt===attempt&&c.digest(old.scheduleBinding)===c.digest(scheduleBinding),"INTENT_CONFLICT");return {kind:"EXISTS",operationId:i.operationId}}
    check(s.intents.length<64&&s.journal.records.length<180,"ADMISSION_CAPACITY");
    check(i.requestedAt<=now,"FUTURE_INTENT");
    const r=request(i);
    const j=queueApply(s,{type:"ENQUEUE",request:r},{authority:{...r,verified:true,principalRef:i.initiatorRef,mode:i.mode,role:a.role,policyAdmitted:i.mode==="AUTO",recoveryAdmitted:i.operationType==="recovery.redeploy",policyRevision:i.policyRevision,expiresAt:a.expiresAt}},now);
    s.intents.push({intent:i,jobId:j.id,incidentRef,attempt,localAttemptId,scheduleBinding,executorId:null,requestId:null,authorityRevisionRef:null,sendAt:null,runRef:null,provider:null,pendingReceipt:null,finalReceipt:null});
    return {kind:"QUEUED",operationId:i.operationId};
  }
  function verifiedOperator(i,action,now,until){
    const p=ports?.authority?.operator?.(copy(i.state.scope),action,now,until===undefined?{}:{until});
    check(p&&p.operatorDecision===action&&incidentScopeEqual(p.scope,i.state.scope)&&id(p.proofRef)&&(action!=="POSTPONE"||p.until===until),"OPERATOR_DENIED");return p;
  }
  function sameExecutor(m,r){const e=executor(m.executorId);return r.platform===e.platform&&r.projectRef===e.projectRef}
  function setUnknown(s,m,j,now){
    if(j.status!=="UNKNOWN")queueApply(s,{type:"UNKNOWN",jobId:j.id,fence:j.fence},{},now);
    if(m.incidentRef){const i=incident(s,m.incidentRef);if(i.state.phase==="ATTEMPT_ACTIVE")i.state=policy.transition(i.state,{kind:"OUTCOME_UNKNOWN",operationId:m.localAttemptId},now,i.state.revision)}
  }
  function transition(state,cmd,now,expectedRevision){
    validate(state);check(nat(now)&&now>=state.lastAt&&expectedRevision===state.revision&&cmd&&typeof cmd.kind==="string","CF1_REVISION");
    const s=copy(state);s.lastAt=now;let out,summary={kind:cmd.kind,at:now},changed=true;
    if(cmd.kind==="OBSERVE_HEALTH"){
      const v=cmd.scope,p=profile(v);
      check(v&&Object.keys(v).length===3&&p.allowedTargetRefs.includes(v.targetRef),"OBSERVATION_SCOPE");
      c.scope({serverId:v.serverId,environment:v.environment});
      const d=verifiedDiagnosis(v,now,0),ref="health-"+c.digest(v);
      const old=s.observations.findIndex(x=>x.ref===ref);
      const row={ref,scope:copy(v),classification:d.classification,scenarioCode:d.scenarioCode,evidenceRefs:d.evidenceRefs,coverage:d.coverage,required:d.required,observedAt:d.observedAt,validUntil:d.validUntil};
      if(old<0){check(s.observations.length<64,"OBSERVATION_CAPACITY");s.observations.push(row)}else s.observations[old]=row;
      out={kind:"HEALTH_OBSERVED",observation:row};summary={...summary,observation:row};
    }else if(cmd.kind==="OPEN_INCIDENT"){
      const v=cmd.scope,ref="inc-"+c.digest({incidentId:v.incidentId,serverId:v.serverId,environment:v.environment}),p=profile(v);
      check(p.allowedTargetRefs.includes(v.targetRef)&&p.capabilities["recovery.redeploy"]==="SUPPORTED","INCIDENT_PROFILE");
      const old=s.incidents.find(i=>i.ref===ref);
      if(old){check(incidentScopeEqual(old.state.scope,v),"INCIDENT_SCOPE_CONFLICT");return {state,changed:false,result:{kind:"EXISTS",incidentRef:ref}}}
      check(!s.incidents.some(i=>c.sameScope(i.state.scope,v)&&i.state.scope.targetRef===v.targetRef&&i.state.phase!=="RESOLVED"),"INCIDENT_ALREADY_OPEN");
      check(s.incidents.length<32&&s.journal.records.length<180,"INCIDENT_CAPACITY");
      const d=verifiedDiagnosis(v,now,0);check(d.classification==="CONFIRMED_REDEPLOY_SAFE","INCIDENT_NOT_CONFIRMED");
      check(cmd.policy===undefined||c.digest(cmd.policy)===c.digest(configuredPolicy),"POLICY_NOT_CONFIGURED");
      const st=policy.createIncident(v,now,configuredPolicy);check(incidentScopeEqual(st.scope,v),"INCIDENT_SCOPE");
      s.incidents.push({ref,state:st,diagnosticRefs:d.evidenceRefs,noticeSends:[]});out={kind:"INCIDENT_OPEN",incidentRef:ref};summary={...summary,incidentRef:ref,evidenceRefs:d.evidenceRefs,scope:st.scope,policy:st.policy};
    }else if(cmd.kind==="EXPIRE_NOTICE"||cmd.kind==="RESERVE_NOTICE"||cmd.kind==="NOTICE"||cmd.kind==="OPERATOR"||cmd.kind==="HEALTHY"){
      const i=incident(s,cmd.incidentRef);
      if(cmd.kind==="EXPIRE_NOTICE"){
        const r=i.noticeSends.find(x=>x.sendRef===cmd.sendRef);
        check(r&&["RESERVED","UNKNOWN","PUBLISHED"].includes(r.status)&&now>=r.deadlineAt,"NOTICE_NOT_EXPIRED");
        r.status="EXPIRED_UNCONFIRMED";summary={...summary,sendRef:r.sendRef,noticeId:r.noticeId,status:r.status};
      }else if(cmd.kind==="RESERVE_NOTICE"){
        check(notices&&i.noticeSends.length<160,"NOTICE_CAPACITY");
        const r=notices.reserve(i,cmd.noticeId,now);
        check(!i.noticeSends.some(x=>x.sendRef===r.sendRef),"NOTICE_SEND_CONFLICT");
        i.noticeSends.push(r);
        i.state=policy.transition(i.state,{kind:"NOTIFICATION",noticeId:cmd.noticeId,status:"ATTEMPTED"},now,i.state.revision);
        summary={...summary,noticeId:cmd.noticeId,sendRef:r.sendRef,noticeRef:r.noticeRef,number:r.number};
        out={kind:"NOTICE_RESERVED_CONTROLLED",send:copy(r)};
      }else if(cmd.kind==="NOTICE"){
        check(notices&&notices.project(i,now).some(n=>n.noticeId===cmd.noticeId),"NOTICE_UNKNOWN");
        check(["UNKNOWN","FAILED","PUBLISHED","DELIVERED","READ"].includes(cmd.status),"NOTICE_STATUS");
        const r=i.noticeSends.find(x=>x.sendRef===cmd.sendRef&&x.noticeId===cmd.noticeId);
        check(r,"NOTICE_RESERVATION_REQUIRED");
        const p=ports?.evidence?.verifyNotice?.(copy(i.state.scope),cmd.noticeId,cmd.status,now,copy(r));
        check(p&&p.noticeId===cmd.noticeId&&p.status===cmd.status&&p.sendRef===r.sendRef&&p.noticeRef===r.noticeRef&&incidentScopeEqual(p.scope,i.state.scope)&&id(p.proofRef),"NOTICE_UNVERIFIED");
        if(r.status===cmd.status){check(r.proofRef===p.proofRef,"NOTICE_PROOF_CONFLICT");return {state,changed:false,result:{kind:"NOTICE_DUPLICATE",sendRef:r.sendRef}}}
        const ranks={RESERVED:0,UNKNOWN:1,PUBLISHED:2,FAILED:3,EXPIRED_UNCONFIRMED:3,DELIVERED:4,READ:5};
        if(ranks[cmd.status]<ranks[r.status])return {state,changed:false,result:{kind:"NOTICE_STALE",sendRef:r.sendRef}};
        check(cmd.status!=="READ"||r.status==="DELIVERED","NOTICE_READ_WITHOUT_DELIVERY");
        r.status=cmd.status;r.proofRef=p.proofRef;
        if(cmd.status!=="UNKNOWN")i.state=policy.transition(i.state,{kind:"NOTIFICATION",noticeId:cmd.noticeId,status:cmd.status},now,i.state.revision,p);
        summary={...summary,noticeId:cmd.noticeId,sendRef:r.sendRef,status:cmd.status,proofRef:p.proofRef};
      }else if(cmd.kind==="OPERATOR"){
        const p=verifiedOperator(i,cmd.action,now,cmd.until);i.state=policy.transition(i.state,{kind:cmd.action,until:cmd.until},now,i.state.revision,p);summary={...summary,action:cmd.action,proofRef:p.proofRef,...(cmd.until===undefined?{}:{until:cmd.until})};
      }else{
        const d=verifiedDiagnosis(i.state.scope,now,i.state.nextAt??now);i.state=policy.transition(i.state,{kind:"RESOLVE_HEALTHY"},now,i.state.revision,{diagnosis:d});
      }
      if(i.state.phase==="RESOLVED"||i.state.phase==="CANCELLED"){
        for(const m of s.intents.filter(m=>m.incidentRef===i.ref)){const q=findJob(s,m);if(q.status==="QUEUED")queueApply(s,{type:"CANCEL_QUEUED",jobId:q.id},{},now)}
      }
      if(cmd.kind!=="RESERVE_NOTICE")out={kind:i.state.phase,incidentRef:i.ref};summary={...summary,incidentRef:i.ref};
    }else if(cmd.kind==="PLAN_RECOVERY"){
      const i=incident(s,cmd.incidentRef),{candidate:a}=policyCandidate(i,now);
      check(a.kind==="CANDIDATE_ONLY","RECOVERY_NOT_ELIGIBLE");
      const p=profile(i.state.scope),operationId=c.recoveryId(i.state.scope,a.attempt),old=s.intents.find(m=>m.intent.operationId===operationId);
      const input={contractVersion:1,operationId,operationType:"recovery.redeploy",...i.state.scope,profileRevision:p.profileRevision,conflictDomainRefs:p.conflictDomainRefs,reasonCode:"INCIDENT_RECOVERY",requestedAt:old?.intent.requestedAt??now,initiatorRef:cmd.initiatorRef,mode:"AUTO",policyRevision:i.state.policy.policyRevision};
      const intent=c.intent(input,p);
      out=enqueue(s,intent,now,i.ref,a.attempt,a.operationId);summary={...summary,operationId,incidentRef:i.ref,intent};
      if(out.kind==="EXISTS")changed=false;
    }else if(cmd.kind==="PLAN_BACKUP"){
      check(schedule,"BACKUP_SCHEDULE_UNAVAILABLE");
      const p=profile(cmd.scope),projection=ports?.backup?.readDue?.(c.scope(cmd.scope),cmd.scheduleId,now);
      const due=schedule.dueProjection(projection,now);
      check(due.kind==="DUE"&&c.sameScope(due.occurrence.scope,p)&&due.occurrence.scheduleId===cmd.scheduleId,"BACKUP_NOT_DUE");
      const i=c.intent({contractVersion:1,operationId:due.operationId,operationType:"backup.tick",...due.occurrence.scope,profileRevision:p.profileRevision,conflictDomainRefs:p.conflictDomainRefs,targetRef:due.targetRef,reasonCode:"DUE",requestedAt:due.occurrence.dueAt,initiatorRef:cmd.initiatorRef,mode:"AUTO",policyRevision:due.occurrence.policyRevision},p);
      out=enqueue(s,i,now,null,null,null,due.occurrence);summary={...summary,operationId:i.operationId,intent:i,occurrence:due.occurrence,proofRef:due.proofRef};if(out.kind==="EXISTS")changed=false;
    }else if(cmd.kind==="ENQUEUE"){
      const i=c.intent(cmd.intent,profile(cmd.intent));check(i.operationType!=="recovery.redeploy"&&i.operationType!=="diagnostic.check"&&!(i.operationType==="backup.tick"&&i.mode==="AUTO"),"USE_DEDICATED_PATH");
      out=enqueue(s,i,now);summary={...summary,operationId:i.operationId,intent:i};if(out.kind==="EXISTS")changed=false;
    }else if(cmd.kind==="CLAIM"||cmd.kind==="BEGIN_SEND"||cmd.kind==="REQUEUE_PREPARED"||cmd.kind==="POLL_RESERVE"||cmd.kind==="MARK_UNKNOWN"){
      const m=findMeta(s,cmd.operationId),j=findJob(s,m),i=m.intent;summary={...summary,operationId:i.operationId};
      if(cmd.kind==="CLAIM"||cmd.kind==="BEGIN_SEND"){
        currentProfile(i);const a=auth(i,cmd.kind,now),e=executor(cmd.kind==="CLAIM"?cmd.executorId:m.executorId);
        if(m.scheduleBinding){
          const projection=ports?.backup?.readDue?.(copy(m.scheduleBinding.scope),m.scheduleBinding.scheduleId,now);
          check(projection,"BACKUP_DUE_RECHECK_DENIED");
          const d=schedule.dueProjection(projection,now);
          check(d.kind==="DUE"&&d.operationId===i.operationId&&d.targetRef===i.targetRef&&c.digest(d.occurrence)===c.digest(m.scheduleBinding),"BACKUP_DUE_RECHECK_DENIED");
          summary={...summary,backupProofRef:d.proofRef};
        }
        check(e.capabilityStatus==="SUPPORTED"&&e.observedAt<=now&&e.validUntil>now&&e.allowedOperations.includes(i.operationType),"EXECUTOR_UNAVAILABLE");
        check(scopes(s,m).length===0,"CONFLICT_DOMAIN_BUSY");
        let incidentRow,diag;
        if(m.incidentRef){incidentRow=incident(s,m.incidentRef);const p=policyCandidate(incidentRow,now);check(p.candidate.kind==="CANDIDATE_ONLY"&&p.candidate.attempt===m.attempt,"RECOVERY_RECHECK_DENIED");diag=p.diagnosis;}
        if(cmd.kind==="CLAIM"){
          check(s.journal.records.length<220,"ADMISSION_CAPACITY");
          const q=queueApply(s,{type:"CLAIM",jobId:j.id},{executionGrant:grant(j,i,a)},now);
          m.executorId=e.executorId;m.authorityRevisionRef=a.authorityRevisionRef;out={kind:"PREPARED",operationId:i.operationId,fence:q.fence};summary={...summary,executorId:e.executorId,fence:q.fence,authorityRevisionRef:a.authorityRevisionRef};
        }else{
          check(cmd.fence===j.fence,"STALE_FENCE");
          check(id(cmd.requestId)&&!s.intents.some(n=>n.requestId===cmd.requestId),"REQUEST_ID_CONFLICT");
          const q=queueApply(s,{type:"BEGIN_SEND",jobId:j.id,fence:j.fence},{executionGrant:grant(j,i,a)},now);
          m.requestId=cmd.requestId;m.sendAt=now;m.authorityRevisionRef=a.authorityRevisionRef;
          if(incidentRow)incidentRow.state=policy.transition(incidentRow.state,{kind:"ADMITTED_ATTEMPT",operationId:m.localAttemptId},now,incidentRow.state.revision,{diagnosis:diag,admission:{operationId:m.localAttemptId,scope:incidentRow.state.scope,policyRevision:i.policyRevision,proofRef:"controlled-fence-"+q.fence}});
          // This is only a persisted controlled reservation; no transport permit.
          out={kind:"SEND_RESERVED_CONTROLLED",operationId:i.operationId,fence:q.fence};summary={...summary,requestId:m.requestId,fence:q.fence,executorId:m.executorId,authorityRevisionRef:m.authorityRevisionRef};
        }
      }else{
        check(cmd.fence===j.fence,"STALE_FENCE");
        if(cmd.kind==="MARK_UNKNOWN"){check(sent.has(j.status),"NOT_SENT");setUnknown(s,m,j,now);out={kind:"RECONCILE_ONLY"}}
        else {let q=queueApply(s,{type:cmd.kind,jobId:j.id,fence:j.fence},{},now);if(cmd.kind==="REQUEUE_PREPARED"){m.executorId=null;m.authorityRevisionRef=null;if(m.incidentRef){const ir=incident(s,m.incidentRef);if(ir.state.cancel||["RESOLVED","EXHAUSTED","CANCELLED"].includes(ir.state.phase))q=queueApply(s,{type:"CANCEL_QUEUED",jobId:q.id},{},now)}}out={kind:q.status};}
      }
    }else if(cmd.kind==="EVENT"){
      const e=c.event(cmd.event),m=findMeta(s,e.operationId),j=findJob(s,m),i=m.intent,h=c.digest(e);
      check(c.sameScope(e,i)&&e.coordinatorEpoch===coordinatorEpoch&&e.fence===j.fence&&e.sourceRef===m.executorId&&e.requestId===m.requestId&&e.incidentId===i.incidentId&&nat(m.sendAt)&&e.observedAt>=m.sendAt&&e.emittedAt<=now,"EVENT_BINDING");
      const proof=ports?.evidence?.verifyEvent?.(copy(e),{intentFingerprint:i.intentFingerprint,executorId:m.executorId,requestId:m.requestId,trustedJobRef:executor(m.executorId).trustedJobRef,targetRef:i.targetRef,profileRevision:i.profileRevision,policyRevision:i.policyRevision});
      // In this controlled profile one admitted source epoch per send; rotation is a separate verified protocol.
      check(m.sourceEpoch===undefined||m.sourceEpoch===e.sourceEpoch,"SOURCE_EPOCH_CONFLICT");
      check(proof&&proof.eventDigest===h&&id(proof.proofRef),"EVENT_UNVERIFIED");
      const key=c.digest({operationId:e.operationId,sourceRef:e.sourceRef,sourceEpoch:e.sourceEpoch,requestId:e.requestId});
      const duplicate=s.events.find(x=>x.eventId===e.eventId);
      if(duplicate){check(duplicate.digest===h,"EVENT_ID_CONFLICT");return {state,changed:false,result:{kind:"ACK_DUPLICATE",eventId:e.eventId}}}
      if(s.replayAnchor){
        const q={anchor:copy(s.replayAnchor),eventId:e.eventId,sourceKey:key,sequence:e.sourceSequence};
        const r=ports?.journal?.lookupVerifiedReplay?.(q);
        check(r&&r.queryDigest===c.digest(q)&&id(r.proofRef)&&["FOUND","ABSENT"].includes(r.idStatus)&&["FOUND","ABSENT"].includes(r.sequenceStatus),"REPLAY_LOOKUP_UNAVAILABLE");
        if(r.idStatus==="FOUND"){check(r.eventDigest===h,"EVENT_ID_CONFLICT");return {state,changed:false,result:{kind:"ACK_DUPLICATE",eventId:e.eventId}}}
        check(r.sequenceStatus==="ABSENT","EVENT_SEQUENCE_CONFLICT");
      }
      check(s.events.length<256,"EVENT_INDEX_FULL");
      const prior=s.events.filter(x=>x.sourceKey===key);check(!prior.some(x=>x.sequence===e.sourceSequence),"EVENT_SEQUENCE_CONFLICT");
      const stale=prior.some(x=>x.sequence>e.sourceSequence);
      s.events.push({eventId:e.eventId,operationId:e.operationId,digest:h,sourceKey:key,sequence:e.sourceSequence});m.sourceEpoch=e.sourceEpoch;
      // A delayed final receipt is evidence, not progress; never discard it solely due to sequence.
      let ignored=stale&&e.eventType!=="FINAL_RECEIPT";
      if(terminal.has(j.status)){
        // Late progress cannot regress a terminal job; a new incompatible receipt is not ACKed.
        if(e.eventType==="FINAL_RECEIPT")check(m.finalReceipt&&c.digest(m.finalReceipt)===c.digest(e.payload),"TERMINAL_RECEIPT_CONFLICT");
        ignored=true;
      }
      if(!ignored){
        check(sent.has(j.status),"EVENT_BEFORE_RESERVATION");
        if(["ACCEPTED","QUEUED","RUNNING","OBSERVATION"].includes(e.eventType)){
          const r=e.payload.executor,ref="run-"+c.digest(r);check(sameExecutor(m,r)&&(!m.runRef||m.runRef===ref),"EXECUTOR_RUN_CONFLICT");
          if(j.remoteStage!==null&&rank[e.payload.stage]<rank[j.remoteStage])ignored=true;
          else {m.runRef=ref;queueApply(s,{type:"OBSERVED",jobId:j.id,fence:j.fence,runRef:ref,stage:e.payload.stage},{verifiedObservation:{verified:true,jobId:j.id,fence:j.fence,runRef:ref,stage:e.payload.stage}},now)}
        }else if(["PROVIDER_ACCEPTED","PROVIDER_PROGRESS"].includes(e.eventType)){
          check(!m.provider||m.provider.providerOperationId===e.payload.providerOperationId,"PROVIDER_OPERATION_CONFLICT");
          if(m.provider&&((["COMPLETED","FAILED"].includes(m.provider.status)&&m.provider.status!==e.payload.status)||(m.provider.status==="RUNNING"&&e.payload.status==="QUEUED")))ignored=true;
          else m.provider=copy(e.payload);
        }else if(e.eventType==="FINAL_RECEIPT"){
          const r=c.receipt(e.payload);
          check(r.operationId===i.operationId&&c.sameScope(r.scope,i)&&r.intentFingerprint===i.intentFingerprint&&r.coordinatorEpoch===coordinatorEpoch&&r.fence===j.fence&&r.observedAt>=m.sendAt&&r.issuedAt<=now&&r.authorityRevisionRef===m.authorityRevisionRef&&(r.executorRefs.length===1&&sameExecutor(m,r.executorRefs[0])||r.executorRefs.length===0&&["NOT_EXECUTED","REJECTED"].includes(r.outcome)&&!m.runRef&&!m.provider),"RECEIPT_BINDING");
          const rp=ports?.evidence?.verifyReceipt?.(copy(r),{intentFingerprint:i.intentFingerprint,executorId:m.executorId,trustedJobRef:executor(m.executorId).trustedJobRef,targetRef:i.targetRef,profileRevision:i.profileRevision});
          check(rp&&rp.receiptDigest===c.digest(r)&&id(rp.proofRef),"RECEIPT_UNVERIFIED");
          const ref=r.executorRefs.length?"run-"+c.digest(r.executorRefs[0]):"no-run-"+c.digest({operationId:i.operationId,requestId:m.requestId,fence:j.fence});check(!m.runRef||m.runRef===ref,"EXECUTOR_RUN_CONFLICT");
          if(m.pendingReceipt)check(m.pendingReceipt.receiptId===r.receiptId&&m.pendingReceipt.outcome===r.outcome,"PENDING_RECEIPT_CONFLICT");
          const nonstandard=!["PASS","FAIL"].includes(r.outcome);
          const noFurtherEffect=!nonstandard||(rp.noFurtherEffect===true&&rp.receiverFenceClosed===true&&rp.requestId===m.requestId&&id(rp.nonexecutionProofRef)&&(!["NOT_EXECUTED","REJECTED"].includes(r.outcome)||rp.noEffectOccurred===true));
          const complete=r.safeReleaseProofRef!==null&&rp.safeReleaseProofRef===r.safeReleaseProofRef&&noFurtherEffect;
          const healthy=r.outcome!=="PASS"||i.operationType!=="recovery.redeploy"||Object.values(r.postcheckSummary).every(x=>x==="PASS");
          if(!complete||!healthy){m.pendingReceipt=copy(r);if(r.executorRefs.length)m.runRef=ref;setUnknown(s,m,j,now)}
          else{
            const legacy={receiptId:r.receiptId,jobId:j.id,fence:j.fence,operation:i.operationType,serverId:i.serverId,environment:i.environment,status:r.outcome==="CANCELLED"?"CANCELLED_REMOTE":r.outcome,runRef:ref,final:true};
            queueApply(s,{type:"RESOLVE",jobId:j.id,fence:j.fence,receipt:legacy},{verifiedReceipt:{...legacy,verified:true,safeToRelease:true,noFurtherEffect}},now);
            m.runRef=ref;m.finalReceipt=copy(r);m.pendingReceipt=null;
            if(m.incidentRef){const ir=incident(s,m.incidentRef);ir.state=policy.transition(ir.state,{kind:"FINAL",operationId:m.localAttemptId,outcome:r.outcome},now,ir.state.revision,{finalReceipt:{scope:ir.state.scope,operationId:m.localAttemptId,receiptId:r.receiptId,safeReleaseProofRef:r.safeReleaseProofRef,completedAt:r.observedAt,outcome:r.outcome}})}
          }
        }else if(e.eventType==="ERROR")setUnknown(s,m,j,now);
      }
      out={kind:ignored?"ACK_IGNORED":"ACK_COMMITTED",eventId:e.eventId};summary={...summary,eventId:e.eventId,operationId:e.operationId,eventDigest:h,event:e,outcome:out.kind};
    }else if(cmd.kind==="COMPACT_REPLAY"){
      // Only terminal operation event identities can leave local state.
      // Active operations retain their full sequence/replay index.
      check(Array.isArray(cmd.operationIds)&&cmd.operationIds.length>0&&cmd.operationIds.length<=16&&cmd.operationIds.every(id)&&new Set(cmd.operationIds).size===cmd.operationIds.length,"REPLAY_COMPACT_INPUT");
      for(const op of cmd.operationIds)check(remoteFinal.has(findJob(s,findMeta(s,op)).status),"REPLAY_OPERATION_ACTIVE");
      const records=s.events.filter(e=>cmd.operationIds.includes(e.operationId));
      check(records.length>0,"REPLAY_COMPACT_EMPTY");
      const batch={previousAnchor:copy(s.replayAnchor),generation:(s.replayAnchor?.generation??0)+1,records:copy(records)};
      const batchDigest=c.digest(batch),p=ports?.journal?.verifyReplayBatch?.({...batch,batchDigest});
      check(p&&p.batchDigest===batchDigest&&p.generation===batch.generation&&/^[a-f0-9]{64}$/.test(p.indexDigest)&&id(p.proofRef),"REPLAY_ARCHIVE_PROOF_REQUIRED");
      s.replayAnchor={generation:p.generation,digest:p.indexDigest,proofRef:p.proofRef};
      s.events=s.events.filter(e=>!cmd.operationIds.includes(e.operationId));
      out={kind:"REPLAY_COMPACTED",count:records.length,anchor:copy(s.replayAnchor)};summary={...summary,batchDigest,count:records.length,anchor:copy(s.replayAnchor)};
    }else if(cmd.kind==="COMPACT"){
      s.journal=journal.compact(s.journal,cmd.count,ports?.journal);out={kind:"COMPACTED",anchor:s.journal.anchor};summary={...summary,anchorSequence:s.journal.anchor.sequence};
    }else fail("CF1_COMMAND");
    if(!changed)return {state,changed:false,result:out};
    s.journal=journal.append(s.journal,summary);s.revision++;check(nat(s.revision),"REVISION_RANGE");
    // Reserve terminal-event slots before accepting other writes. Optional progress
    // must not consume capacity earmarked for already prepared/sent operations.
    const outstanding=s.queue.jobs.filter(j=>active.has(j.status)).length;
    const noticeOutstanding=s.incidents.reduce((n,i)=>n+i.noticeSends.filter(x=>["RESERVED","UNKNOWN","PUBLISHED"].includes(x.status)).length,0);
    check(s.journal.records.length+2*outstanding+noticeOutstanding+1<=256&&s.events.length+outstanding<=256,"TERMINAL_RESERVE");
    validate(s);return {state:s,changed:true,result:out};
  }
  function apply(store,cmd,now,expectedRevision){
    const before=store.read();check(before&&before.revision===expectedRevision,"CF1_REVISION");
    const t=transition(before,cmd,now,expectedRevision);
    if(t.changed){
      if(typeof store.checkCapacity==="function")store.checkCapacity(t.state);
      check(store.compareAndSwap(expectedRevision,t.state)===true,"CAS_UNCERTAIN");check(JSON.stringify(store.read())===JSON.stringify(t.state),"COMMIT_READBACK_UNCERTAIN")}
    return t.result;
  }
  function wakes(s,now,limit=20,verifiedBackupProjections=[]){
    validate(s);const w=[],backup=schedule?schedule.wakes(verifiedBackupProjections,now):{wakes:[],alerts:[]};
    for(const i of s.incidents){if(!i.state.hold&&!i.state.cancel&&nat(i.state.nextAt))w.push({scopeRef:i.ref,phase:i.state.phase,reason:"INCIDENT_DUE",nextWakeAt:i.state.nextAt,deadlineAt:i.state.nextAt,generation:i.state.revision+1,priority:"CRITICAL"})}
    for(const m of s.intents){
      const j=findJob(s,m);
      if(active.has(j.status)&&nat(j.nextCheckAt))w.push({scopeRef:m.intent.operationId,phase:j.status,reason:"RECONCILE",nextWakeAt:j.nextCheckAt,deadlineAt:j.nextCheckAt,generation:s.revision+1,priority:"CRITICAL"});
      if(j.status==="QUEUED"&&scopes(s,m).length===0&&!s.queue.jobs.some(q=>q.id!==j.id&&active.has(q.status)&&c.sameScope(q.request,j.request))){
        let due=j.createdAt;
        if(m.incidentRef){const ir=incident(s,m.incidentRef);if(ir.state.hold||ir.state.cancel||!nat(ir.state.nextAt)||["RESOLVED","EXHAUSTED","CANCELLED"].includes(ir.state.phase))continue;due=Math.max(due,ir.state.nextAt)}
        w.push({scopeRef:m.intent.operationId,phase:"QUEUED",reason:"DISPATCH_DUE",nextWakeAt:due,deadlineAt:due,generation:s.revision+1,priority:m.incidentRef?"CRITICAL":"NORMAL"});
      }
    }
    // Suppress occurrences that already have a durable logical operation.
    w.push(...backup.wakes.filter(x=>!s.intents.some(m=>m.intent.operationId===x.scopeRef)));
    if(notices)for(const i of s.incidents)w.push(...notices.wakes(i,now));
    return {...planner.plan(w,now,limit),backupAlerts:backup.alerts};
  }
  function report(s,ref,now){
    validate(s);const i=incident(s,ref);
    return {incidentRef:ref,scope:copy(i.state.scope),phase:i.state.phase,hold:i.state.hold,nextRecoveryAt:i.state.nextAt,attempts:copy(i.state.attempts),diagnosticRefs:copy(i.diagnosticRefs),notifications:notices?notices.project(i,now):[],history:copy(i.state.history)};
  }
  function status(s,now){
    validate(s);check(nat(now),"STATUS_CLOCK");
    return {observedAt:now,servers:profileList.flatMap(p=>p.allowedTargetRefs.map(targetRef=>{
      const o=s.observations.find(x=>c.sameScope(x.scope,p)&&x.scope.targetRef===targetRef);
      const fresh=o&&o.observedAt<=now&&o.validUntil>now;
      const jobs=s.intents.filter(m=>c.sameScope(m.intent,p)).map(m=>({operationId:m.intent.operationId,mode:c.operationMode(m.intent.operationType),phase:findJob(s,m).status}));
      return {serverId:p.serverId,environment:p.environment,targetRef,classification:fresh?o.classification:"UNKNOWN",scenarioCode:fresh?o.scenarioCode:"UNASSESSED_OR_STALE",lastObservation:o?copy(o):null,healthScore:null,recoveryComplexity:null,jobs};
    })),executors:executorList.map(e=>({executorId:e.executorId,platform:e.platform,capabilityStatus:e.observedAt<=now&&e.validUntil>now?e.capabilityStatus:"STALE",observedAt:e.observedAt,actualAvailability:"UNKNOWN"}))};
  }
  return {empty,validate,transition,apply,wakes,report,status};
}
