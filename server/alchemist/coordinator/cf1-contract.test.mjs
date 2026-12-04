import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createCf1Contract} from './cf1-contract.mjs';
import {createCf1Diagnostics} from './cf1-diagnostics.mjs';
const c=createCf1Contract(s=>createHash('sha256').update(s).digest('hex'));
const p={serverId:'s1',environment:'test',profileRevision:1,providerAdapterRef:'provider',allowedTargetRefs:['target'],conflictDomainRefs:['db','traffic'],capabilities:{'backup.tick':'SUPPORTED','recovery.redeploy':'SUPPORTED'},verificationProfileRef:'verify',schedulePolicyRef:'schedule'};
const base={contractVersion:1,operationId:'op-1',operationType:'backup.tick',serverId:'s1',environment:'test',profileRevision:1,conflictDomainRefs:['traffic','db'],targetRef:'target',reasonCode:'DUE',requestedAt:1,initiatorRef:'scheduler',mode:'AUTO',policyRevision:1};
test('F01/F02 exact profile, canonical scope and legacy adapter',()=>{
 const i=c.intent(base,p);assert.deepEqual(i.conflictDomainRefs,['db','traffic']);
 assert.equal(c.intent({...base,conflictDomainRefs:['db','traffic']},p).intentFingerprint,i.intentFingerprint);
 assert.notEqual(c.intent({...base,reasonCode:'OTHER'},p).intentFingerprint,i.intentFingerprint);
 assert.throws(()=>c.intent({...base,intentFingerprint:'a'.repeat(64)},p));
 for(const patch of [{contractVersion:2},{conflictDomainRefs:['db']},{targetRef:'other'},{secret:'x'},{operationType:'recovery.restore'},{backupId:'backup-'+'a'.repeat(64)}])assert.throws(()=>c.intent({...base,...patch},p));
 assert.equal(c.legacy(i).requestId,i.operationId);
 const r={incidentId:'i1',serverId:'s1',environment:'test',targetRef:'target',releaseSha:'b'.repeat(40)};
 assert.notEqual(c.recoveryId(r,1),c.recoveryId({...r,serverId:'s2'},1));assert.notEqual(c.recoveryId(r,1),c.recoveryId(r,2));assert.throws(()=>c.recoveryId(r,4));
 assert.equal(c.canonical({b:2,a:1}),'{"a":1,"b":2}');
 assert.throws(()=>c.canonical({a:undefined}));assert.throws(()=>c.canonical({a:1.5}));
});
test('F04/F08 typed event and receipt',()=>{
 const i=c.intent(base,p);const run={platform:'GITHUB',projectRef:'repo',workflowRunId:'run1',runAttempt:1,jobId:'job'};
 const payload={executor:run,stage:'RUNNING'};
 const e={contractVersion:1,eventId:'e1',operationId:i.operationId,serverId:'s1',environment:'test',coordinatorEpoch:1,fence:1,sourceRef:'exec',sourceEpoch:1,sourceSequence:1,eventType:'RUNNING',observedAt:2,emittedAt:3,payload,payloadFingerprint:c.digest(payload)};
 assert.equal(c.event(e).eventId,'e1');assert.throws(()=>c.event({...e,payload:{...payload,stage:'QUEUED'}}));assert.throws(()=>c.event({...e,sourceSequence:0}));assert.throws(()=>c.runRef({...run,pipelineId:'bad'}));
 const receipt={contractVersion:1,receiptId:'r1',operationId:i.operationId,scope:{serverId:'s1',environment:'test'},intentFingerprint:i.intentFingerprint,coordinatorEpoch:1,fence:1,executorRefs:[run],providerRefs:[],outcome:'FAIL',observedAt:4,issuedAt:5,evidenceRefs:['proof'],postcheckSummary:{release:'UNKNOWN',data:'UNKNOWN',schema:'UNKNOWN',security:'UNKNOWN',readiness:'FAIL'},safeReleaseProofRef:null,authorityRevisionRef:'rev'};
 assert.equal(c.receipt(receipt).safeReleaseProofRef,null);assert.throws(()=>c.receipt({...receipt,token:'secret'}));assert.throws(()=>c.receipt({...receipt,issuedAt:3}));
});
test('F05 classification is based on complete fresh evidence, not a score',()=>{
 const d=createCf1Diagnostics(c);const ctx={targetRef:'target',now:10,notBefore:5};
 const probes=d.requiredChecks.map(probeId=>({probeId,sourceRef:'diag',diagnosticRevision:'rev',targetRef:'target',observedAt:6,validUntil:20,status:probeId==='app-ready'?'FAIL':'PASS',evidenceRef:'ev-'+probeId,reasonCode:'TEST'}));
 assert.equal(d.classify(probes,ctx).classification,'CONFIRMED_REDEPLOY_SAFE');
 assert.equal(d.classify(probes.filter(p=>p.probeId!=='security-ready'),ctx).classification,'INCONCLUSIVE');
 assert.equal(d.classify(probes,{...ctx,now:20}).classification,'INCONCLUSIVE');
 assert.equal(d.classify(probes.map(p=>p.probeId==='planned-clear'?{...p,status:'FAIL'}:p),ctx).classification,'PLANNED_WORK');
 assert.equal(d.classify(probes.map(p=>p.probeId==='data-ready'?{...p,status:'FAIL'}:p),ctx).scenarioCode,'DATA_OR_SCHEMA_FAULT');
 assert.equal(d.classify(probes.map(p=>({...p,status:'PASS'})),ctx).classification,'HEALTHY');
 assert.throws(()=>d.classify([...probes,probes[0]],ctx));
});
test('F07 scheduler contract and disabled types',()=>{
 const occ={scheduleId:'night',scope:{serverId:'s1',environment:'test'},timezone:'UTC+03:00',occurrenceKey:'day-2026-12-04',dueAt:1,deadlineAt:2,policyRevision:1};
 assert.equal(c.occurrence(occ).occurrenceKey,occ.occurrenceKey);assert.throws(()=>c.occurrence({...occ,timezone:'LOCAL'}));
 assert.equal(c.wake({scopeRef:'job',phase:'UNKNOWN',reason:'RECONCILE',nextWakeAt:1,deadlineAt:2,generation:1,priority:'CRITICAL'}).priority,'CRITICAL');
 assert.throws(()=>c.wake({scopeRef:'job',phase:'UNKNOWN',reason:'RECONCILE',nextWakeAt:3,deadlineAt:2,generation:1,priority:'CRITICAL'}));
 assert.equal(c.operationMode('planned.update'),'UPDATE');assert.equal(c.activeTypes.includes('recovery.failover'),false);
});
