import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createCoordinatorCore} from './core.mjs';
import {createRecoveryPolicy} from './recovery-policy.mjs';
import {createCf1Contract} from './cf1-contract.mjs';
import {createCf1Diagnostics} from './cf1-diagnostics.mjs';
import {createCf1Journal} from './cf1-journal.mjs';
import {createCf1WakePlanner} from './cf1-wake.mjs';
import {createCf1Coordinator} from './cf1-coordinator.mjs';
import {createCf1Schedule} from './cf1-schedule.mjs';
import {createCf1Notices} from './cf1-notices.mjs';
import {createCf1ExecutorDescriptors} from './cf1-executor.mjs';
import {createCf1SnapshotStore} from './cf1-store.mjs';
import {createCf1Checkpoint} from './cf1-checkpoint.mjs';
const T=Date.UTC(2026,11,4,2), M=60000,H=60*M;
const c=createCf1Contract(s=>createHash('sha256').update(s).digest('hex')),d=createCf1Diagnostics(c),j=createCf1Journal(c),w=createCf1WakePlanner(c);
const schedule=createCf1Schedule(c),notices=createCf1Notices(c),adapter=createCf1ExecutorDescriptors(c);
const profiles=['s1','s2','s3'].map(serverId=>({serverId,environment:'test',profileRevision:1,providerAdapterRef:'provider',allowedTargetRefs:['target'],conflictDomainRefs:[serverId==='s3'?'other-db':'shared-db'],capabilities:{'backup.tick':'SUPPORTED','recovery.redeploy':'SUPPORTED','planned.update':'SUPPORTED'},verificationProfileRef:'verify',schedulePolicyRef:'schedule'}));
const executors=[{executorId:'exec',platform:'GITHUB',projectRef:'repo',trustedJobRef:'job',allowedOperations:['backup.tick','recovery.redeploy','planned.update'],capabilityStatus:'SUPPORTED',observedAt:T-1,validUntil:T+24*H}];
const scope={incidentId:'i1',serverId:'s1',environment:'test',targetRef:'target',releaseSha:'a'.repeat(40)};
function fixture(){
 let diagnosis='FAIL',allow=true,safe=true,archived=false,backupProjection=null,nonexecution=false,replayArchive=false,replayLookup=true;const archivedEvents=[];
 const ports={authority:{evaluate:(i,phase,now)=>allow?{decision:'ALLOW',intentFingerprint:i.intentFingerprint,principalRef:i.initiatorRef,policyRevision:i.policyRevision,coordinatorEpoch:1,authorityRevisionRef:'rev',proofRef:'proof',expiresAt:now+M,role:'OWNER'}:null,operator:(scope,action,now,details)=>({operatorDecision:action,scope,proofRef:'operator',...(details??{})})},
 evidence:{verifiedProbes:(scope,profile,now)=>d.requiredChecks.map(probeId=>({probeId,sourceRef:'diag',diagnosticRevision:'rev',targetRef:scope.targetRef,observedAt:now,validUntil:now+M,status:probeId==='app-ready'?diagnosis:'PASS',evidenceRef:'ev-'+probeId,reasonCode:'TEST'})),verifyNotice:(scope,noticeId,status,now,r)=>({scope,noticeId,status,sendRef:r.sendRef,noticeRef:r.noticeRef,proofRef:'notice'}),verifyEvent:e=>({eventDigest:c.digest(e),proofRef:'ev'}),verifyReceipt:r=>({receiptDigest:c.digest(r),proofRef:'receipt',safeReleaseProofRef:safe?r.safeReleaseProofRef:null,...(nonexecution?{noFurtherEffect:true,receiverFenceClosed:true,noEffectOccurred:true,requestId:'req-'+r.operationId,nonexecutionProofRef:'closed-receiver'}:{})})},
 backup:{readDue:()=>backupProjection},journal:{verifyArchivedBatch:b=>archived?{batchDigest:b.batchDigest,sequence:b.toAnchor.sequence,hash:b.toAnchor.hash,proofRef:'archive'}:null,verifyReplayBatch:b=>{if(!replayArchive)return null;archivedEvents.push(...b.records);return {batchDigest:b.batchDigest,generation:b.generation,indexDigest:c.digest(archivedEvents),proofRef:'archive-index'}},lookupVerifiedReplay:q=>{if(!replayLookup)return null;const e=archivedEvents.find(e=>e.eventId===q.eventId),seq=archivedEvents.find(e=>e.sourceKey===q.sourceKey&&e.sequence===q.sequence);return {queryDigest:c.digest(q),proofRef:'lookup',idStatus:e?'FOUND':'ABSENT',eventDigest:e?.digest,sequenceStatus:seq?'FOUND':'ABSENT'}}}};
 const a=createCf1Coordinator({contract:c,core:createCoordinatorCore({cf1Controlled:true}),policy:createRecoveryPolicy(),diagnostics:d,journal:j,planner:w,schedule,notices,ports,profiles,executors});
 let s=a.empty();let cas=true,loseReadback=false;
 const store={read:()=>JSON.parse(JSON.stringify(s)),compareAndSwap:(rev,next)=>{if(!cas||s.revision!==rev)return false;s=JSON.parse(JSON.stringify(next));if(loseReadback)throw Error('lost commit response');return true}};
 const apply=(cmd,now=T)=>a.apply(store,cmd,now,s.revision);
 return {a,apply,get s(){return store.read()},setDiagnosis:x=>diagnosis=x,setAllow:x=>allow=x,setSafe:x=>safe=x,setNonexecution:x=>nonexecution=x,setReplayArchive:x=>replayArchive=x,setReplayLookup:x=>replayLookup=x,setArchived:x=>archived=x,setCas:x=>cas=x,setLost:x=>loseReadback=x,setBackup:x=>backupProjection=x,store};
}
function intent(serverId,operationId,operationType='backup.tick'){return {contractVersion:1,operationId,operationType,...(operationType==='planned.update'?{releaseSha:'b'.repeat(40)}:{}),serverId,environment:'test',profileRevision:1,conflictDomainRefs:[serverId==='s3'?'other-db':'shared-db'],targetRef:'target',reasonCode:'DUE',requestedAt:T,initiatorRef:'scheduler',mode:'MANUAL',policyRevision:1}}
function send(f,op,at=T){const claim=f.apply({kind:'CLAIM',operationId:op,executorId:'exec'},at);return f.apply({kind:'BEGIN_SEND',operationId:op,fence:claim.fence,requestId:'req-'+op},at)}
const run={platform:'GITHUB',projectRef:'repo',workflowRunId:'run',runAttempt:1,jobId:'job'};
function event(f,op,seq,type,payload,at=T+M,eventId='ev-'+op+'-'+seq){const m=f.s.intents.find(x=>x.intent.operationId===op),job=f.s.queue.jobs.find(x=>x.id===m.jobId);return {contractVersion:1,eventId,operationId:op,requestId:m.requestId,...(m.intent.incidentId?{incidentId:m.intent.incidentId}:{}),serverId:m.intent.serverId,environment:m.intent.environment,coordinatorEpoch:1,fence:job.fence,sourceRef:'exec',sourceEpoch:1,sourceSequence:seq,eventType:type,observedAt:at,emittedAt:at,payload,payloadFingerprint:c.digest(payload)}}
function receipt(f,op,at,outcome='FAIL',safe='release-proof'){const m=f.s.intents.find(x=>x.intent.operationId===op),job=f.s.queue.jobs.find(x=>x.id===m.jobId);return {contractVersion:1,receiptId:'receipt-'+op.slice(0,80),operationId:op,scope:{serverId:m.intent.serverId,environment:m.intent.environment},intentFingerprint:m.intent.intentFingerprint,coordinatorEpoch:1,fence:job.fence,executorRefs:[run],providerRefs:['p1'],outcome,observedAt:at,issuedAt:at,evidenceRefs:['proof'],postcheckSummary:{release:'PASS',data:'PASS',schema:'PASS',security:'PASS',readiness:outcome==='PASS'?'PASS':'FAIL'},safeReleaseProofRef:safe,authorityRevisionRef:'rev'}}
test('shared domains and planned work serialize through one queue; different domains proceed',()=>{
 const f=fixture();f.apply({kind:'ENQUEUE',intent:intent('s1','op1','planned.update')});f.apply({kind:'ENQUEUE',intent:intent('s2','op2')});f.apply({kind:'ENQUEUE',intent:intent('s3','op3')});
 const a=send(f,'op1');assert.equal(a.kind,'SEND_RESERVED_CONTROLLED');assert.throws(()=>send(f,'op2'),/CONFLICT_DOMAIN_BUSY/);send(f,'op3');
 f.apply({kind:'MARK_UNKNOWN',operationId:'op1',fence:a.fence},T+M);assert.throws(()=>send(f,'op2',T+M),/CONFLICT_DOMAIN_BUSY/);
 assert.equal(f.apply({kind:'EVENT',event:event(f,'op1',1,'FINAL_RECEIPT',receipt(f,'op1',T+M))},T+M).kind,'ACK_COMMITTED');
 send(f,'op2',T+M);assert.equal(f.s.queue.jobs.filter(x=>x.status==='CLAIMED').length,2);
 assert.throws(()=>createCoordinatorCore().normalizeRequest({version:1,requestId:'x',serverId:'s1',environment:'test',operation:'planned.update'}));
});
test('CAS failures, authority and expired unsent preparation',()=>{
 const f=fixture();f.setAllow(false);assert.throws(()=>f.apply({kind:'ENQUEUE',intent:intent('s1','x')}),/AUTHORITY_DENIED/);f.setAllow(true);
 f.setCas(false);assert.throws(()=>f.apply({kind:'ENQUEUE',intent:intent('s1','x')}),/CAS_UNCERTAIN/);assert.equal(f.s.intents.length,0);f.setCas(true);
 f.apply({kind:'ENQUEUE',intent:intent('s1','x')});assert.equal(f.apply({kind:'ENQUEUE',intent:intent('s1','x')}).kind,'EXISTS');
 assert.throws(()=>f.apply({kind:'ENQUEUE',intent:{...intent('s1','x'),reasonCode:'OTHER'}}),/INTENT_CONFLICT/);
 const p=f.apply({kind:'CLAIM',operationId:'x',executorId:'exec'});f.setAllow(false);assert.throws(()=>f.apply({kind:'BEGIN_SEND',operationId:'x',fence:p.fence,requestId:'req-x'}),/AUTHORITY_DENIED/);
 f.setAllow(true);f.apply({kind:'REQUEUE_PREPARED',operationId:'x',fence:p.fence},T+M);
 const p2=f.apply({kind:'CLAIM',operationId:'x',executorId:'exec'},T+M);assert.notEqual(p2.fence,p.fence);
 assert.throws(()=>f.apply({kind:'BEGIN_SEND',operationId:'x',fence:p.fence,requestId:'req-x'},T+M),/STALE_FENCE/);
});
test('events: callback before HTTP response, persistent duplicate ACK, ordering, receipt vs release',()=>{
 const f=fixture();f.apply({kind:'ENQUEUE',intent:intent('s1','op1')});send(f,'op1');
 const e=event(f,'op1',2,'RUNNING',{executor:run,stage:'RUNNING'});f.setLost(true);assert.throws(()=>f.apply({kind:'EVENT',event:e},T+M),/lost commit/);f.setLost(false);
 assert.equal(f.apply({kind:'EVENT',event:e},T+M).kind,'ACK_DUPLICATE');
 assert.equal(f.apply({kind:'EVENT',event:event(f,'op1',1,'QUEUED',{executor:run,stage:'QUEUED'})},T+M).kind,'ACK_IGNORED');
 assert.equal(f.s.queue.jobs[0].remoteStage,'RUNNING');
 assert.throws(()=>f.apply({kind:'EVENT',event:event(f,'op1',3,'ERROR',{reasonCode:'X'},T+M,e.eventId)},T+M),/EVENT_ID_CONFLICT/);
 f.setSafe(false);const r=receipt(f,'op1',T+M);
 f.apply({kind:'EVENT',event:event(f,'op1',3,'FINAL_RECEIPT',r)},T+M);assert.equal(f.s.queue.jobs[0].status,'UNKNOWN');
 f.setSafe(true);f.apply({kind:'EVENT',event:event(f,'op1',4,'FINAL_RECEIPT',r)},T+M);assert.equal(f.s.queue.jobs[0].status,'FAIL');
 assert.equal(f.apply({kind:'EVENT',event:event(f,'op1',5,'RUNNING',{executor:run,stage:'RUNNING'})},T+M).kind,'ACK_IGNORED');
});
test('recovery incident policy + existing queue share one committed revision',()=>{
 const f=fixture();const ir=f.apply({kind:'OPEN_INCIDENT',scope}).incidentRef;
 assert.throws(()=>f.apply({kind:'PLAN_RECOVERY',incidentRef:ir,initiatorRef:'scheduler'},T+14*M),/RECOVERY_NOT_ELIGIBLE/);
 const op=f.apply({kind:'PLAN_RECOVERY',incidentRef:ir,initiatorRef:'scheduler'},T+15*M).operationId;
 const p=f.apply({kind:'CLAIM',operationId:op,executorId:'exec'},T+15*M);
 f.apply({kind:'OPERATOR',incidentRef:ir,action:'HOLD'},T+15*M);
 assert.throws(()=>f.apply({kind:'BEGIN_SEND',operationId:op,fence:p.fence,requestId:'req-'+op},T+15*M),/RECOVERY_RECHECK_DENIED/);
 assert.equal(f.s.incidents[0].state.attempts.length,0);
 f.apply({kind:'OPERATOR',incidentRef:ir,action:'RESUME'},T+15*M);
 f.apply({kind:'BEGIN_SEND',operationId:op,fence:p.fence,requestId:'req-'+op},T+15*M);
 assert.equal(f.s.incidents[0].state.attempts.length,1);
 f.apply({kind:'MARK_UNKNOWN',operationId:op,fence:p.fence},T+16*M);assert.equal(f.s.incidents[0].state.phase,'UNKNOWN');
 const at=T+20*M;f.apply({kind:'EVENT',event:event(f,op,1,'FINAL_RECEIPT',receipt(f,op,at),at)},at);
 assert.equal(f.s.incidents[0].state.nextAt,at+2*H);
 assert.throws(()=>f.apply({kind:'PLAN_RECOVERY',incidentRef:ir,initiatorRef:'scheduler'},at+2*H-1),/RECOVERY_NOT_ELIGIBLE/);
 assert.equal(f.a.wakes(f.s,at).ready.some(x=>x.phase==='NOTIFICATION'),true);
 assert.equal(f.a.wakes(f.s,at+16*M).nextWakeAt,at+2*H);
 const op2=f.apply({kind:'PLAN_RECOVERY',incidentRef:ir,initiatorRef:'scheduler'},at+2*H).operationId;
 assert.notEqual(op,op2);f.setDiagnosis('PASS');assert.throws(()=>send(f,op2,at+2*H),/RECOVERY_RECHECK_DENIED/);
 f.apply({kind:'HEALTHY',incidentRef:ir},at+2*H);assert.equal(f.s.incidents[0].state.phase,'RESOLVED');
 assert.equal(f.s.queue.jobs.find(x=>x.request.requestId===op2).status,'CANCELLED');
});
test('journal compaction requires readback and retains replay identity; wake generations',()=>{
 const f=fixture();f.apply({kind:'ENQUEUE',intent:intent('s1','op1')});send(f,'op1');const e=event(f,'op1',1,'RUNNING',{executor:run,stage:'RUNNING'});f.apply({kind:'EVENT',event:e},T+M);
 const head=j.verify(f.s.journal);assert.throws(()=>f.apply({kind:'COMPACT',count:3},T+M),/ARCHIVE_READBACK_REQUIRED/);f.setArchived(true);f.apply({kind:'COMPACT',count:3},T+M);
 assert.equal(f.s.journal.anchor.sequence,3);assert.equal(j.verify(f.s.journal).sequence,head.sequence+1);assert.equal(f.apply({kind:'EVENT',event:e},T+M).kind,'ACK_DUPLICATE');
 const tampered=f.s;tampered.journal.records[0].summary.kind='BAD';assert.throws(()=>f.a.validate(tampered),/JOURNAL_CHAIN/);
 const wake={scopeRef:'x',phase:'UNKNOWN',reason:'RECONCILE',nextWakeAt:T,deadlineAt:T+M,generation:1,priority:'CRITICAL'};
 assert.equal(w.plan([wake,{...wake,generation:2,nextWakeAt:T+M}],T).ready.length,0);
 assert.throws(()=>w.plan([wake,{...wake,nextWakeAt:T+M}],T),/WAKE_CONFLICT/);
 assert.deepEqual(w.plan([wake],T+2*M).missed,['x']);
});

test('incident identity does not reset attempt budget; only configured policy accepted',()=>{
 const f=fixture(),ir=f.apply({kind:'OPEN_INCIDENT',scope}).incidentRef;
 assert.equal(f.apply({kind:'OPEN_INCIDENT',scope}).incidentRef,ir);
 assert.throws(()=>f.apply({kind:'OPEN_INCIDENT',scope:{...scope,releaseSha:'b'.repeat(40)}}),/INCIDENT_SCOPE_CONFLICT/);
 assert.throws(()=>f.apply({kind:'OPEN_INCIDENT',scope:{...scope,incidentId:'i2'}}),/INCIDENT_ALREADY_OPEN/);
 const g=fixture();assert.throws(()=>g.apply({kind:'OPEN_INCIDENT',scope,policy:{...createRecoveryPolicy().defaults(),fastWaitMinutes:1}}),/POLICY_NOT_CONFIGURED/);
});
test('absolute backup occurrence, stable ID, stale due proof and wake suppression',()=>{
 const f=fixture(),scope={serverId:'s1',environment:'test'};
 const occurrence=schedule.dailyOccurrence({scheduleId:'night',scope,localDate:'2026-12-04',localMinute:300,deadlineMinutes:60,policyRevision:1});
 assert.equal(occurrence.dueAt,T);
 assert.throws(()=>schedule.dailyOccurrence({scheduleId:'night',scope,localDate:'2026-02-30',localMinute:1,deadlineMinutes:60,policyRevision:1}));
 const proj={occurrence,validUntil:T+H,operationType:'backup.tick',targetRef:'target',proofRef:'due-proof'};
 f.setBackup(proj);assert.throws(()=>f.apply({kind:'PLAN_BACKUP',scope,scheduleId:'night',initiatorRef:'scheduler'},T-1),/BACKUP_NOT_DUE/);
 assert.equal(f.a.wakes(f.s,T,20,[proj]).ready.length,1);
 const op=f.apply({kind:'PLAN_BACKUP',scope,scheduleId:'night',initiatorRef:'scheduler'},T).operationId;
 assert.equal(f.apply({kind:'PLAN_BACKUP',scope,scheduleId:'night',initiatorRef:'scheduler'},T+1).operationId,op);
 assert.equal(f.a.wakes(f.s,T,20,[proj]).ready[0].reason,'DISPATCH_DUE');
 assert.throws(()=>f.apply({kind:'PLAN_BACKUP',scope,scheduleId:'night',initiatorRef:'scheduler'},T+H),/BACKUP_NOT_DUE/);
 assert.equal(f.a.wakes(f.s,T+H,20,[proj]).backupAlerts[0].reason,'STALE');
});
test('notification projection: bounded delivery attempts, explicit receipt, full report',()=>{
 const f=fixture(),ir=f.apply({kind:'OPEN_INCIDENT',scope}).incidentRef;
 const proposal=()=>f.a.report(f.s,ir,T).notifications.find(x=>x.noticeId==='proposal');
 assert.equal(proposal().nextAt,T);assert.equal(proposal().deliveryStatus,'PENDING');
 const sendRef=f.apply({kind:'RESERVE_NOTICE',incidentRef:ir,noticeId:'proposal'},T).send.sendRef;
 assert.equal(proposal().nextAt,T+3*M);
 f.apply({kind:'NOTICE',incidentRef:ir,noticeId:'proposal',sendRef,status:'FAILED'},T+M);
 assert.equal(proposal().deliveryStatus,'FAILED');
 assert.throws(()=>f.apply({kind:'NOTICE',incidentRef:ir,noticeId:'fake',status:'DELIVERED'},T+M),/NOTICE_UNKNOWN/);
 f.apply({kind:'NOTICE',incidentRef:ir,noticeId:'proposal',sendRef,status:'DELIVERED'},T+2*M);
 assert.equal(proposal().deliveryStatus,'DELIVERED');assert.equal(proposal().read,false);assert.equal(proposal().nextAt,null);
 assert.equal(f.s.incidents[0].state.nextAt,T+7*M);
 const g=fixture(),ir2=g.apply({kind:'OPEN_INCIDENT',scope}).incidentRef;assert.equal(g.a.report(g.s,ir2,T+15*M).notifications.find(x=>x.noticeId==='proposal').nextAt,null);
});
test('executor descriptor is read-only planning and binds operation and approved job',()=>{
 const f=fixture();f.apply({kind:'ENQUEUE',intent:intent('s1','op1')});send(f,'op1');
 const m=f.s.intents[0],job=f.s.queue.jobs[0];
 const desc=adapter.descriptor({intent:m.intent,job,assignment:m,executorProfile:executors[0],coordinatorEpoch:1});
 assert.equal(desc.kind,'CONTROLLED_DESCRIPTOR');assert.equal(adapter.lookupPlan(desc,null).kind,'LOOKUP_CORRELATED_OPERATION');
 assert.equal(adapter.observe(desc,{binding:desc.inputs,trustedJobRef:'job',run,status:'completed'}).stage,'COMPLETED_UNVERIFIED');
 assert.equal(adapter.observe(desc,{binding:{...desc.inputs,fence:99},trustedJobRef:'job',run,status:'completed'}).kind,'UNKNOWN');
 assert.throws(()=>adapter.descriptor({intent:m.intent,job:{...job,status:'PREPARED'},assignment:m,executorProfile:executors[0],coordinatorEpoch:1}),/DESCRIPTOR_DENIED/);
 const e=event(f,'op1',1,'RUNNING',{executor:run,stage:'RUNNING'});f.apply({kind:'EVENT',event:e},T+M);
 assert.throws(()=>f.apply({kind:'EVENT',event:{...event(f,'op1',2,'RUNNING',{executor:run,stage:'RUNNING'}),sourceEpoch:2}},T+M),/SOURCE_EPOCH_CONFLICT/);
});

test('integrated snapshot CAS: power loss before/after HEAD, no false ACK, no genesis on loss',()=>{
 const f=fixture(),a=f.a,data=new Map();let locked=false,headFault=null;
 const port={withLock(fn){assert.equal(locked,false);locked=true;try{return fn()}finally{locked=false}},keys:()=>[...data.keys()],get:k=>data.get(k)??null,set(k,v){if(k.endsWith('.head')&&headFault==='BEFORE')throw Error('power loss');data.set(k,v);if(k.endsWith('.head')&&headFault==='AFTER')throw Error('lost ACK')},sha256:x=>createHash('sha256').update(x).digest('hex')};
 const make=()=>createCf1SnapshotStore(port,{validate:a.validate}),store=make();
 assert.throws(()=>store.read(),/CF1_STATE_MISSING/);store.initialize(a.empty());assert.throws(()=>store.initialize(a.empty()),/CF1_STATE_ALREADY_OR_PARTIAL/);
 const cmd={kind:'ENQUEUE',intent:intent('s1','op1')};
 headFault='BEFORE';assert.throws(()=>a.apply(store,cmd,T,0),/CF1_STORE_WRITE_UNCERTAIN/);assert.equal(store.read().revision,0);
 headFault='AFTER';assert.throws(()=>a.apply(store,cmd,T,0),/CF1_STORE_WRITE_UNCERTAIN/);
 headFault=null;const resumed=make();assert.equal(resumed.read().revision,1);assert.equal(a.apply(resumed,cmd,T,1).kind,'EXISTS');
 const p=a.apply(resumed,{kind:'CLAIM',operationId:'op1',executorId:'exec'},T,1);
 a.apply(resumed,{kind:'BEGIN_SEND',operationId:'op1',fence:p.fence,requestId:'req-op1'},T,2);
 assert.equal(make().read().queue.jobs[0].status,'CLAIMED');
 assert.throws(()=>a.apply(resumed,{kind:'MARK_UNKNOWN',operationId:'op1',fence:p.fence},T-1,3),/CF1_REVISION/);
 const checkpoint=resumed.checkpoint(),key='gas7.cf1.v2.'+checkpoint.head.slot+'.0';
 const raw=data.get(key);data.set(key,(raw[0]==='x'?'y':'x')+raw.slice(1));assert.throws(()=>resumed.read(),/CF1_STORE_CORRUPT/);
 data.set(key,'x'.repeat(2001));assert.throws(()=>resumed.read(),/CF1_PART_MISSING/);
 data.delete('gas7.cf1.v2.head');assert.throws(()=>resumed.read(),/CF1_STATE_MISSING/);assert.throws(()=>resumed.initialize(a.empty()),/CF1_STATE_ALREADY_OR_PARTIAL/);
});
test('state binding detects tampering and queued wake respects shared domain',()=>{
 const f=fixture();f.apply({kind:'ENQUEUE',intent:intent('s1','op1')});f.apply({kind:'ENQUEUE',intent:intent('s2','op2')});
 assert.equal(f.a.wakes(f.s,T).ready.filter(x=>x.reason==='DISPATCH_DUE').length,2);
 send(f,'op1');assert.equal(f.a.wakes(f.s,T).ready.some(x=>x.scopeRef==='op2'),false);
 const s=f.s;s.intents[0].intent.targetRef='bad';assert.throws(()=>f.a.validate(s),/STATE_BINDING/);
});

test('operator execute-now, postpone and takeover preserve the recovery budget',()=>{
 const f=fixture(),ir=f.apply({kind:'OPEN_INCIDENT',scope}).incidentRef;
 f.apply({kind:'OPERATOR',incidentRef:ir,action:'POSTPONE',until:T+H},T+M);
 assert.equal(f.s.incidents[0].state.nextAt,T+H);
 assert.throws(()=>f.apply({kind:'PLAN_RECOVERY',incidentRef:ir,initiatorRef:'scheduler'},T+15*M),/RECOVERY_NOT_ELIGIBLE/);
 f.apply({kind:'OPERATOR',incidentRef:ir,action:'EXECUTE_NOW'},T+15*M);
 const op=f.apply({kind:'PLAN_RECOVERY',incidentRef:ir,initiatorRef:'scheduler'},T+15*M).operationId;
 const q=send(f,op,T+15*M);f.apply({kind:'OPERATOR',incidentRef:ir,action:'TAKE_CONTROL'},T+16*M);
 assert.equal(f.s.incidents[0].state.hold,true);
 const at=T+20*M;f.apply({kind:'EVENT',event:event(f,op,1,'FINAL_RECEIPT',receipt(f,op,at),at)},at);
 assert.throws(()=>f.apply({kind:'OPERATOR',incidentRef:ir,action:'EXECUTE_NOW'},at+M),/RETRY_INTERVAL_REQUIRED/);
 assert.equal(f.s.incidents[0].state.attempts.length,1);
 f.apply({kind:'OPERATOR',incidentRef:ir,action:'RESUME'},at+2*H);
 assert.equal(f.s.incidents[0].state.hold,false);assert.equal(q.kind,'SEND_RESERVED_CONTROLLED');
});
test('independent checkpoint and archived journal chain: stale or altered snapshot never activates',()=>{
 const f=fixture(),kit=createCf1Checkpoint({contract:c,journal:j,validate:f.a.validate,sha256:s=>createHash('sha256').update(s).digest('hex')});
 const old=kit.make(f.s,T);f.apply({kind:'ENQUEUE',intent:intent('s1','op1')});send(f,'op1');
 const cp=kit.make(f.s,T),port={readVerifiedCurrentCheckpoint:()=>({...cp.header,headerDigest:cp.headerDigest,proofRef:'independent'})};
 assert.equal(kit.verify(cp,port).kind,'QUARANTINED');assert.deepEqual(kit.verify(cp,port).unresolved,['op1']);
 assert.throws(()=>kit.verify(old,port),/CHECKPOINT_INDEPENDENT_PROOF_REQUIRED/);
 assert.throws(()=>kit.verify(cp,{}),/CHECKPOINT_INDEPENDENT_PROOF_REQUIRED/);
 const corrupted={...cp,headerDigest:'0'.repeat(64)};assert.throws(()=>kit.verify(corrupted,port),/CHECKPOINT_TAMPER/);
 const head=j.verify(f.s.journal),batch=j.batch(f.s.journal,f.s.journal.records.length);
 assert.deepEqual(j.verifyBatches(f.s.journal.anchor,[batch],head),head);
 assert.throws(()=>j.verifyBatches(f.s.journal.anchor,[],head),/ARCHIVE_HEAD_MISMATCH/);
 assert.throws(()=>j.verifyBatches(f.s.journal.anchor,[{...batch,batchDigest:'0'.repeat(64)}],head),/ARCHIVE_CHAIN/);
});
test('planned update must pin an exact release; bare planned intent denied',()=>{
 const f=fixture();const i=intent('s1','update','planned.update');delete i.releaseSha;
 assert.throws(()=>f.apply({kind:'ENQUEUE',intent:i}),/CF1_RECOVERY_FIELDS/);
});

test('automatic backup is admitted from P22 due proof only and rechecked immediately before send',()=>{
 const f=fixture(),scope={serverId:'s1',environment:'test'},occurrence=schedule.dailyOccurrence({scheduleId:'night',scope,localDate:'2026-12-04',localMinute:300,deadlineMinutes:60,policyRevision:1});
 assert.throws(()=>f.apply({kind:'ENQUEUE',intent:{...intent('s1','auto'),mode:'AUTO'}}),/USE_DEDICATED_PATH/);
 const proj={occurrence,validUntil:T+H,operationType:'backup.tick',targetRef:'target',proofRef:'due-proof'};
 f.setBackup(proj);const op=f.apply({kind:'PLAN_BACKUP',scope,scheduleId:'night',initiatorRef:'scheduler'}).operationId;
 const p=f.apply({kind:'CLAIM',operationId:op,executorId:'exec'});
 f.setBackup(null);assert.throws(()=>f.apply({kind:'BEGIN_SEND',operationId:op,fence:p.fence,requestId:'req-'+op}),/BACKUP_DUE_RECHECK_DENIED/);
 assert.equal(f.s.queue.jobs[0].status,'PREPARED');
 f.setBackup(proj);assert.equal(f.apply({kind:'BEGIN_SEND',operationId:op,fence:p.fence,requestId:'req-'+op}).kind,'SEND_RESERVED_CONTROLLED');
});
test('MASTER status distinguishes fresh diagnostic evidence, staleness and executor capability',()=>{
 const f=fixture(),scope={serverId:'s1',environment:'test',targetRef:'target'};
 assert.equal(f.a.status(f.s,T).servers[0].classification,'UNKNOWN');
 f.apply({kind:'OBSERVE_HEALTH',scope});assert.equal(f.a.status(f.s,T).servers[0].classification,'CONFIRMED_REDEPLOY_SAFE');
 assert.equal(f.a.status(f.s,T+M).servers[0].classification,'UNKNOWN');
 f.setDiagnosis('PASS');f.apply({kind:'OBSERVE_HEALTH',scope},T+M);
 assert.equal(f.a.status(f.s,T+M).servers[0].classification,'HEALTHY');
 assert.equal(f.a.status(f.s,T+M).executors[0].actualAvailability,'UNKNOWN');
 assert.equal(f.a.status(f.s,T+M).servers[0].healthScore,null);
});

test('verified nonexecution closes the receiver fence; receipt alone never releases it',()=>{
 const f=fixture();f.apply({kind:'ENQUEUE',intent:intent('s1','op1')});send(f,'op1');
 const at=T+M,r={...receipt(f,'op1',at,'NOT_EXECUTED'),executorRefs:[],providerRefs:[]};
 f.apply({kind:'EVENT',event:event(f,'op1',1,'FINAL_RECEIPT',r,at)},at);assert.equal(f.s.queue.jobs[0].status,'UNKNOWN');
 f.apply({kind:'ENQUEUE',intent:intent('s2','op2')},at);assert.throws(()=>send(f,'op2',at),/CONFLICT_DOMAIN_BUSY/);
 f.setNonexecution(true);
 f.apply({kind:'EVENT',event:event(f,'op1',2,'FINAL_RECEIPT',r,at)},at);
 assert.equal(f.s.queue.jobs[0].status,'NOT_EXECUTED');send(f,'op2',at);
});
test('late final evidence survives newer progress and cancelled remote work remains distinct',()=>{
 const f=fixture();f.apply({kind:'ENQUEUE',intent:intent('s1','op1')});send(f,'op1');
 const at=T+M;f.apply({kind:'EVENT',event:event(f,'op1',3,'RUNNING',{executor:run,stage:'RUNNING'},at)},at);
 f.setNonexecution(true);f.apply({kind:'EVENT',event:event(f,'op1',2,'FINAL_RECEIPT',receipt(f,'op1',at,'CANCELLED'),at)},at);
 assert.equal(f.s.queue.jobs[0].status,'CANCELLED_REMOTE');assert.equal(f.s.intents[0].finalReceipt.outcome,'CANCELLED');
});
test('terminal record and index reserve rejects optional progress before it can consume final slot',()=>{
 const f=fixture();f.apply({kind:'ENQUEUE',intent:intent('s1','op1')});send(f,'op1');
 let s=f.s;while(s.journal.records.length<253)s.journal=j.append(s.journal,{kind:'SYNTHETIC',at:T});
 const e=event(f,'op1',1,'RUNNING',{executor:run,stage:'RUNNING'},T+M);
 assert.throws(()=>f.a.transition(s,{kind:'EVENT',event:e},T+M,s.revision),/TERMINAL_RESERVE/);
 const fin=event(f,'op1',2,'FINAL_RECEIPT',receipt(f,'op1',T+M),T+M);
 const next=f.a.transition(s,{kind:'EVENT',event:fin},T+M,s.revision).state;
 assert.equal(next.queue.jobs[0].status,'FAIL');assert.equal(next.journal.records.length,254);
});
test('bounded snapshot refuses preparation without space for final receipt',()=>{
 const f=fixture(),data=new Map(),port={withLock:fn=>fn(),keys:()=>[...data.keys()],get:k=>data.get(k)??null,set:(k,v)=>data.set(k,v),sha256:s=>createHash('sha256').update(s).digest('hex')};
 const store=createCf1SnapshotStore(port,{validate:f.a.validate,maxChunks:8});store.initialize(f.a.empty());
 f.a.apply(store,{kind:'ENQUEUE',intent:intent('s1','op1')},T,0);
 assert.throws(()=>f.a.apply(store,{kind:'CLAIM',operationId:'op1',executorId:'exec'},T,1),/CF1_TERMINAL_BYTE_RESERVE/);
 assert.equal(store.read().queue.jobs[0].status,'QUEUED');
});

test('notification reservation survives lost commit response and prevents duplicate reservation',()=>{
 const f=fixture(),ir=f.apply({kind:'OPEN_INCIDENT',scope}).incidentRef;
 assert.throws(()=>f.apply({kind:'NOTICE',incidentRef:ir,noticeId:'proposal',sendRef:'fake',status:'DELIVERED'},T),/NOTICE_RESERVATION_REQUIRED/);
 f.setLost(true);assert.throws(()=>f.apply({kind:'RESERVE_NOTICE',incidentRef:ir,noticeId:'proposal'},T),/lost commit/);f.setLost(false);
 const saved=f.s.incidents[0].noticeSends[0];assert.equal(saved.status,'RESERVED');
 assert.throws(()=>f.apply({kind:'RESERVE_NOTICE',incidentRef:ir,noticeId:'proposal'},T),/NOTICE_NOT_DUE/);
 f.apply({kind:'NOTICE',incidentRef:ir,noticeId:'proposal',sendRef:saved.sendRef,status:'UNKNOWN'},T+M);
 assert.equal(f.a.report(f.s,ir,T+M).notifications.find(n=>n.noticeId==='proposal').deliveryStatus,'ATTEMPTED');
 const second=f.apply({kind:'RESERVE_NOTICE',incidentRef:ir,noticeId:'proposal'},T+3*M).send;
 assert.notEqual(saved.sendRef,second.sendRef);assert.equal(saved.noticeRef,second.noticeRef);
 const cmd={kind:'NOTICE',incidentRef:ir,noticeId:'proposal',sendRef:second.sendRef,status:'DELIVERED'};
 f.apply(cmd,T+4*M);const rev=f.s.revision;assert.equal(f.apply(cmd,T+4*M).kind,'NOTICE_DUPLICATE');assert.equal(f.s.revision,rev);
 assert.equal(f.s.incidents[0].state.nextAt,T+9*M);
 assert.throws(()=>f.apply({kind:'RESERVE_NOTICE',incidentRef:ir,noticeId:'proposal'},T+6*M),/NOTICE_NOT_DUE/);
});

test('external replay index compacted only after verified archive, old IDs stay protected',()=>{
 const f=fixture();f.apply({kind:'ENQUEUE',intent:intent('s1','op1')});send(f,'op1');
 const at=T+M,e=event(f,'op1',1,'RUNNING',{executor:run,stage:'RUNNING'},at);
 f.apply({kind:'EVENT',event:e},at);
 assert.throws(()=>f.apply({kind:'COMPACT_REPLAY',operationIds:['op1']},at),/REPLAY_OPERATION_ACTIVE/);
 f.apply({kind:'EVENT',event:event(f,'op1',2,'FINAL_RECEIPT',receipt(f,'op1',at),at)},at);
 assert.throws(()=>f.apply({kind:'COMPACT_REPLAY',operationIds:['op1']},at),/REPLAY_ARCHIVE_PROOF_REQUIRED/);
 f.setReplayArchive(true);assert.equal(f.apply({kind:'COMPACT_REPLAY',operationIds:['op1']},at).count,2);
 assert.equal(f.s.events.length,0);assert.equal(f.apply({kind:'EVENT',event:e},at).kind,'ACK_DUPLICATE');
 const conflict={...e,eventType:'ERROR',payload:{reasonCode:'OTHER'},payloadFingerprint:c.digest({reasonCode:'OTHER'})};
 assert.throws(()=>f.apply({kind:'EVENT',event:conflict},at),/EVENT_ID_CONFLICT/);
 assert.throws(()=>f.apply({kind:'EVENT',event:{...e,eventId:'different'}},at),/EVENT_SEQUENCE_CONFLICT/);
 f.setReplayLookup(false);assert.throws(()=>f.apply({kind:'EVENT',event:e},at),/REPLAY_LOOKUP_UNAVAILABLE/);
});
test('unconfirmed notices expire without inventing delivery and late proof stays possible',()=>{
 const f=fixture(),ir=f.apply({kind:'OPEN_INCIDENT',scope}).incidentRef;
 const r=f.apply({kind:'RESERVE_NOTICE',incidentRef:ir,noticeId:'proposal'},T).send;
 assert.throws(()=>f.apply({kind:'EXPIRE_NOTICE',incidentRef:ir,sendRef:r.sendRef},T+14*M),/NOTICE_NOT_EXPIRED/);
 assert.equal(f.a.wakes(f.s,T+15*M).ready.some(x=>x.reason==='NOTICE_EXPIRE'),true);
 f.apply({kind:'EXPIRE_NOTICE',incidentRef:ir,sendRef:r.sendRef},T+15*M);
 assert.equal(f.a.report(f.s,ir,T+15*M).notifications.find(n=>n.noticeId==='proposal').deliveryStatus,'UNCONFIRMED');
 f.apply({kind:'NOTICE',incidentRef:ir,noticeId:'proposal',sendRef:r.sendRef,status:'DELIVERED'},T+16*M);
 assert.equal(f.a.report(f.s,ir,T+16*M).notifications.find(n=>n.noticeId==='proposal').deliveryStatus,'DELIVERED');
 assert.equal(f.s.incidents[0].state.nextAt,T+15*M);
});
