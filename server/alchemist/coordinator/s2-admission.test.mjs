import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createCf1Contract} from './cf1-contract.mjs';
import {createCf1ReceiverGate} from './cf1-receiver.mjs';
import {createS2AdmissionStore} from './s2-admission-store.mjs';
import {createS2GithubAdapter} from './s2-github-adapter.mjs';
const c=createCf1Contract(s=>createHash('sha256').update(s).digest('hex')),T=100000;
function fixture(){
 const profile=({serverId,environment})=>({serverId,environment,profileRevision:1,providerAdapterRef:'provider',allowedTargetRefs:['target'],conflictDomainRefs:['shared'],capabilities:{'backup.create':'SUPPORTED'},verificationProfileRef:'verify',schedulePolicyRef:'schedule'});
 const executor={executorId:'exec',platform:'GITHUB',projectRef:'repo',trustedJobRef:'job',allowedOperations:['backup.create'],capabilityStatus:'SUPPORTED',observedAt:T-1,validUntil:T+600000};
 const gate=createCf1ReceiverGate({contract:c,ports:{registry:{server:profile,executor:()=>executor},authority:{verifyCurrent:(b,phase,now,receiverFence)=>({decision:'ALLOW',bindingDigest:c.digest(b),authorityRevisionRef:b.authorityRevisionRef,authorityEpoch:1,proofRef:'auth',expiresAt:now+60000,receiverFence})}}});
 let s=gate.empty(),allow=true,lost=false,missing=false,stale=false;
 const ns='synthetic-receiver',anchor=()=>({namespace:ns,revision:s.revision,stateDigest:c.digest(s),anchorRef:'anchor-'+s.revision});
 const guard={proofRef:'action-proof',authorityRevisionRef:'rev',authorityEpoch:1,actionDigest:c.digest({action:'test'}),expiresAt:T+60000};
 const backend={readVerifiedCurrent:()=>missing?null:{kind:'CURRENT',namespace:ns,proofRef:'read',state:structuredClone(s),anchor:stale?{...anchor(),revision:0}:anchor()},commitGuarded:r=>{
   if(!allow)return {kind:'DENIED'};
   if(c.digest(r.expectedAnchor)!==c.digest(anchor()))return {kind:'CONFLICT'};
   const {namespace,expectedAnchor,nextRevision,nextDigest}=r;
   if(r.guard.proofRef!==guard.proofRef||r.guard.transitionDigest!==c.digest({namespace,expectedAnchor,nextRevision,nextDigest})||c.digest(r.nextState)!==nextDigest)return {kind:'DENIED'};
   s=structuredClone(r.nextState);if(lost)throw Error('lost backend ACK');
   return {kind:'COMMITTED',requestDigest:r.requestDigest,anchor:anchor(),commitProofRef:'commit'};
 }};
 const make=()=>createS2AdmissionStore({contract:c,validate:gate.validate,backend,namespace:ns,guardForTransition:v=>({...guard,transitionDigest:c.digest(v)}),clock:()=>T});
 function input(op,serverId='s1',coordinatorRef='c1'){
   const scope={serverId,environment:'test'},intent=c.intent({contractVersion:1,operationId:op,operationType:'backup.create',...scope,profileRevision:1,conflictDomainRefs:['shared'],targetRef:'target',reasonCode:'TEST',requestedAt:T,initiatorRef:'scheduler',mode:'AUTO',policyRevision:1},profile(scope));
   return {intent,coordinatorRef,descriptor:{kind:'CONTROLLED_DESCRIPTOR',platform:'GITHUB',projectRef:'repo',trustedJobRef:'job',executorId:'exec',inputs:{operationId:op,requestId:'req-'+op,intentFingerprint:intent.intentFingerprint,...scope,targetRef:'target',operationType:'backup.create',profileRevision:1,policyRevision:1,coordinatorEpoch:1,fence:1,authorityRevisionRef:'rev'}}};
 }
 return {gate,make,input,allow:x=>allow=x,lost:x=>lost=x,missing:x=>missing=x,stale:x=>stale=x};
}
test('S2-C existing receiver reducer on independent guarded CAS port, restart and conflict',()=>{
 const f=fixture(),a=f.make(),r=f.gate.reserve(a,0,T,f.input('op1'));
 assert.equal(r.kind,'CONTROLLED_RECEIVER_RESERVED');const b=f.make();
 assert.equal(f.gate.lookup(b,'op1').record.phase,'RESERVED');
 assert.throws(()=>f.gate.reserve(b,1,T,f.input('op2','s2','c2')),/RECEIVER_DOMAIN_BUSY/);
 f.allow(false);assert.throws(()=>f.gate.begin(b,1,T,{operationId:'op1',bindingDigest:r.bindingDigest,receiverFence:r.receiverFence}),/S2_COMMIT_DENIED/);
 assert.equal(b.read().revision,1);
 f.allow(true);f.lost(true);assert.throws(()=>f.gate.begin(b,1,T,{operationId:'op1',bindingDigest:r.bindingDigest,receiverFence:r.receiverFence}),/lost backend ACK/);
 f.lost(false);assert.equal(f.gate.lookup(f.make(),'op1').record.phase,'EFFECT_RESERVED');
 assert.throws(()=>f.gate.begin(f.make(),2,T,{operationId:'op1',bindingDigest:r.bindingDigest,receiverFence:r.receiverFence}),/RECEIVER_RECONCILE_ONLY/);
});
test('S2-C missing state and stale independent anchor cannot initialize or write',()=>{
 const f=fixture(),s=f.make();f.gate.reserve(s,0,T,f.input('op1'));
 f.stale(true);assert.throws(()=>s.read(),/S2_ANCHOR_MISMATCH/);f.stale(false);f.missing(true);
 assert.throws(()=>s.read(),/S2_STATE_UNKNOWN/);assert.equal(s.initialize,undefined);
});
const a=createS2GithubAdapter(c),p={version:1,purpose:'SYNTHETIC_ROUNDTRIP',environment:'synthetic-test',testId:'test1',repositoryId:'123',installationId:'456',workflowId:'789',workflowRef:'owner/repo/.github/workflows/test.yml@refs/heads/test',workflowSha:'a'.repeat(40),sourceSha:'b'.repeat(40),gitRef:'refs/heads/test',jobRef:'job',gasTestRef:'test-endpoint',machineProfileRef:'machine',expiresAt:T+60000};
test('S2-D read/dispatch credential scopes separate and test-only exact pins',()=>{
 assert.equal(a.credentialPlan(p,'READ',T).permissions.actions,'read');
 assert.equal(a.credentialPlan(p,'DISPATCH',T).repositoryWideActionsWrite,true);
 assert.throws(()=>a.profile({...p,repositoryId:123}),/S2_GITHUB_PROFILE/);
 assert.throws(()=>a.profile({...p,environment:'production'}),/S2_GITHUB_PROFILE/);
 assert.throws(()=>a.profile({...p,workflowRef:p.workflowRef.replace('@refs/heads/test','@refs/heads/wrong')}),/S2_GITHUB_PROFILE/);
 assert.throws(()=>a.profile({...p,url:'https://example.invalid'}),/S2_GITHUB_PROFILE/);
 const input={requestId:'req1',messageId:'msg1',nonce:'nonce1',payloadDigest:c.digest({kind:'TEST_HELLO'})};
 const binding={profileDigest:c.digest(p),testId:p.testId,...input};
 assert.throws(()=>a.dispatchPlan(p,input,null,T),/S2_GITHUB_DISPATCH_PROOF/);
 const plan=a.dispatchPlan(p,input,{decision:'ALLOW',purpose:'SYNTHETIC_DISPATCH',bindingDigest:c.digest(binding),proofRef:'iam',expiresAt:T+1000},T);
 assert.throws(()=>a.dispatchPlan({...p,workflowId:'790'},input,{decision:'ALLOW',purpose:'SYNTHETIC_DISPATCH',bindingDigest:c.digest(binding),proofRef:'iam',expiresAt:T+1000},T),/S2_GITHUB_DISPATCH_PROOF/);
 assert.equal(plan.providerMutation,false);assert.equal(a.dispatchResult(plan,204).kind,'API_ACK_UNCORRELATED');
 for(const status of [undefined,404,429,500])assert.equal(a.dispatchResult(plan,status).redispatch,false);
 assert.equal(a.lookupPlan(p,'req1').kind,'CORRELATION_LOOKUP_ONLY');
 assert.equal(a.lookupPlan(p,'req1',{runId:'12',runAttempt:1}).kind,'EXACT_RUN_LOOKUP_ONLY');
});
test('S2-D callback only consumes exact verified IAM payload/workflow/job projection',()=>{
 const expected={requestId:'req1',nonce:'nonce1',runId:'12',runAttempt:1,jobId:'34'},payload={kind:'TEST_FINAL'};
 const binding={profileDigest:c.digest(p),testId:p.testId,requestId:expected.requestId,nonce:expected.nonce,payloadDigest:c.digest(payload),repositoryId:p.repositoryId,workflowId:p.workflowId,workflowRef:p.workflowRef,workflowSha:p.workflowSha,sourceSha:p.sourceSha,gitRef:p.gitRef,jobRef:p.jobRef,jobId:expected.jobId,runId:expected.runId,runAttempt:expected.runAttempt};
 const proof={decision:'ALLOW',purpose:'SYNTHETIC_CALLBACK',bindingDigest:c.digest(binding),proofRef:'iam',expiresAt:T+1000};
 assert.equal(a.callbackProjection(p,expected,payload,proof,T).kind,'VERIFIED_PROJECTION_CONTROLLED');
 assert.throws(()=>a.callbackProjection(p,expected,{kind:'OTHER'},proof,T),/S2_GITHUB_CALLBACK_PROOF/);
 assert.throws(()=>a.callbackProjection(p,{...expected,jobId:'35'},payload,proof,T),/S2_GITHUB_CALLBACK_PROOF/);
 assert.throws(()=>a.callbackProjection(p,expected,payload,{...proof,purpose:'SYNTHETIC_DISPATCH'},T),/S2_GITHUB_CALLBACK_PROOF/);
 assert.throws(()=>a.callbackProjection(p,expected,payload,proof,T+1000),/S2_GITHUB_CALLBACK_PROOF/);
});
