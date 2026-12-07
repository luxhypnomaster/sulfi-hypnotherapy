import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createCf1Contract} from './cf1-contract.mjs';
import {createCf1ReceiverGate} from './cf1-receiver.mjs';
import {createCf1SyntheticTestPlan} from './cf1-test-plan.mjs';
const T=Date.UTC(2026,11,4,0),c=createCf1Contract(s=>createHash('sha256').update(s).digest('hex'));
function fixture(){
 let allow=true,epoch=1,closed=false,profileRevision=1,lose=false;
 const profile=({serverId,environment})=>({serverId,environment,profileRevision,providerAdapterRef:'provider',allowedTargetRefs:['target'],conflictDomainRefs:['shared'],capabilities:{'backup.create':'SUPPORTED'},verificationProfileRef:'verify',schedulePolicyRef:'schedule'});
 const executor={executorId:'exec',platform:'GITHUB',projectRef:'repo',trustedJobRef:'job',allowedOperations:['backup.create'],capabilityStatus:'SUPPORTED',observedAt:T-1,validUntil:T+600000};
 const ports={registry:{server:profile,executor:()=>executor},authority:{verifyCurrent:(b,phase,now,receiverFence)=>allow?{decision:'ALLOW',bindingDigest:c.digest(b),authorityRevisionRef:b.authorityRevisionRef,authorityEpoch:epoch,proofRef:'authority',expiresAt:now+60000,receiverFence}:null},evidence:{verifyClosure:(r,receiptRef)=>closed?{bindingDigest:r.bindingDigest,receiverFence:r.receiverFence,receiptRef,noFurtherEffect:true,receiverFenceClosed:true,proofRef:'closure'}:null}};
 const gate=createCf1ReceiverGate({contract:c,ports});let s=gate.empty();
 const store={read:()=>structuredClone(s),compareAndSwap:(rev,next)=>{if(s.revision!==rev)return false;s=structuredClone(next);if(lose)throw Error('lost receiver ACK');return true}};
 function input(op,serverId='s1',coordinatorRef='c1'){
  const scope={serverId,environment:'test'},intent=c.intent({contractVersion:1,operationId:op,operationType:'backup.create',...scope,profileRevision:1,conflictDomainRefs:['shared'],targetRef:'target',reasonCode:'TEST',requestedAt:T,initiatorRef:'scheduler',mode:'AUTO',policyRevision:1},profile(scope));
  const descriptor={kind:'CONTROLLED_DESCRIPTOR',platform:'GITHUB',projectRef:'repo',trustedJobRef:'job',executorId:'exec',inputs:{operationId:op,requestId:'req-'+op,intentFingerprint:intent.intentFingerprint,...scope,targetRef:'target',operationType:'backup.create',profileRevision:1,policyRevision:1,coordinatorEpoch:1,fence:1,authorityRevisionRef:'rev'}};
  return {intent,descriptor,coordinatorRef};
 }
 return {gate,store,input,reserve:(i)=>gate.reserve(store,s.revision,T,i),begin:r=>gate.begin(store,s.revision,T,{operationId:r.operationId??'op1',bindingDigest:r.bindingDigest,receiverFence:r.receiverFence}),close:r=>gate.close(store,s.revision,T,{operationId:'op1',bindingDigest:r.bindingDigest,receiverFence:r.receiverFence,receiptRef:'receipt'}),unknown:r=>gate.unknown(store,s.revision,T,{operationId:'op1',bindingDigest:r.bindingDigest,receiverFence:r.receiverFence}),allow:x=>allow=x,epoch:x=>epoch=x,closed:x=>closed=x,profileRevision:x=>profileRevision=x,lose:x=>lose=x};
}
test('independent receiver serializes overlapping domains across distinct coordinators',()=>{
 const f=fixture(),i=f.input('op1'),a=f.reserve(i);
 assert.equal(a.kind,'CONTROLLED_RECEIVER_RESERVED');
 assert.equal(f.reserve(i).kind,'ALREADY_RESERVED_LOOKUP_ONLY');
 assert.throws(()=>f.reserve(f.input('op2','s2','c2')),/RECEIVER_DOMAIN_BUSY/);
 assert.equal(f.begin(a).kind,'CONTROLLED_EFFECT_RESERVED');
 assert.throws(()=>f.begin(a),/RECEIVER_RECONCILE_ONLY/);
 assert.equal(f.unknown(a).kind,'RECONCILE_ONLY');
 assert.throws(()=>f.reserve(f.input('op2','s2','c2')),/RECEIVER_DOMAIN_BUSY/);
 assert.throws(()=>f.close(a),/RECEIVER_CLOSURE_REQUIRED/);
 f.closed(true);assert.equal(f.close(a).kind,'CLOSED');assert.ok(f.reserve(f.input('op2','s2','c2')).receiverFence>a.receiverFence);
});
test('receiver denies altered binding, revoked authority and changed profile before effect',()=>{
 const f=fixture(),i=f.input('op1');assert.throws(()=>f.reserve({...i,descriptor:{...i.descriptor,inputs:{...i.descriptor.inputs,targetRef:'other'}}}),/RECEIVER_INTENT_MISMATCH/);
 const a=f.reserve(i);f.allow(false);assert.throws(()=>f.begin(a),/RECEIVER_AUTHORITY_DENIED/);
 f.allow(true);f.epoch(2);assert.throws(()=>f.begin(a),/RECEIVER_AUTHORITY_CHANGED/);
 f.epoch(1);f.profileRevision(2);assert.throws(()=>f.begin(a),/RECEIVER_PROFILE_CHANGED/);
});
test('lost receiver commit response requires lookup, never repeated effect',()=>{
 const f=fixture(),i=f.input('op1');f.lose(true);assert.throws(()=>f.reserve(i),/lost receiver ACK/);f.lose(false);
 const saved=f.gate.lookup(f.store,'op1').record;assert.equal(saved.phase,'RESERVED');
 assert.equal(f.reserve(i).kind,'ALREADY_RESERVED_LOOKUP_ONLY');f.lose(true);assert.throws(()=>f.begin(saved),/lost receiver ACK/);f.lose(false);
 assert.equal(f.gate.lookup(f.store,'op1').record.phase,'EFFECT_RESERVED');assert.throws(()=>f.begin(saved),/RECEIVER_RECONCILE_ONLY/);
 assert.equal(f.gate.lookup(f.store,'missing').kind,'NOT_FOUND_UNPROVEN');
});
test('synthetic integration plan has no default authority and cannot select operational actions',()=>{
 const a=createCf1SyntheticTestPlan(c),p={version:1,purpose:'SYNTHETIC_ROUNDTRIP',environment:'synthetic-test',testId:'test1',sourceSha:'a'.repeat(40),workflowSha:'b'.repeat(40),projectRef:'repo',workflowRef:'workflow',gasTestRef:'test-endpoint',machineProfileRef:'machine',expiresAt:T+60000};
 const proof={verify:p=>({profileDigest:c.digest(p),proofRef:'test-proof',expiresAt:T+30000})};
 assert.equal(a.evaluate(p,{},T).reason,'OWNER_APPROVAL_REQUIRED');
 assert.equal(a.evaluate(p,{ownerApproval:proof},T).reason,'S2_MACHINE_TRUST_REQUIRED');
 assert.equal(a.evaluate(p,{ownerApproval:proof,machineTrust:proof,isolation:proof},T).reason,'RECEIVER_ADMISSION_REQUIRED');
 assert.equal(a.evaluate({...p,operation:'recovery.redeploy'},{},T).reason,'INVALID_TEST_PROFILE');
 assert.equal(a.evaluate({...p,environment:'production'},{},T).reason,'INVALID_TEST_PROFILE');
 const v=a.evaluate(p,{ownerApproval:proof,machineTrust:proof,isolation:proof,receiver:proof},T);assert.equal(v.kind,'READY_FOR_SEPARATELY_AUTHORIZED_TEST');assert.equal(v.providerMutation,false);
});
