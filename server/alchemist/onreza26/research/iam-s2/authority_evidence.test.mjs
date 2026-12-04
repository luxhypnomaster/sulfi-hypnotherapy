import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {wire,fingerprint} from './node_verifier.mjs';
import {signingInput,verifyCurrent,validateRegistryChange,verifyClosure} from './authority_evidence.mjs';
const keys=Object.fromEntries(['observer','root','machine','approval','closure','next'].map(k=>[k,generateKeyPairSync('rsa',{modulusLength:2048,publicExponent:65537})]));
const pem=k=>keys[k].publicKey.export({format:'pem',type:'spki'});
const fp=k=>fingerprint(pem(k));
const pack=(kind,value,k)=>({value,signature:sign('RSA-SHA256',Buffer.from(signingInput(kind,value)),keys[k].privateKey).toString('base64url')});
const D=wire.digest;
const cred=(k,extra={})=>({keyId:k,keyVersion:1,publicKey:pem(k),fingerprint:fp(k),status:'ACTIVE',...extra});
const reg=()=>({version:2,environment:'synthetic-i1',epoch:7,revisionRef:'rev-8',state:'READY',pendingIntents:[],credentials:[cred('machine',{principal:'fixture'})],authorizers:[cred('approval')]});
const head=(r,retired=[],sequence=8)=>({namespace:'s2-fixture',sequence,epoch:r.epoch,revisionRef:r.revisionRef,registryDigest:D(r),retirementDigest:D(retired),pendingDigest:D(r.pendingIntents),state:r.state});
function fixture(){
 const registry=reg(),retired=[],h=head(registry),expected={namespace:h.namespace,challenge:'a'.repeat(64),audience:'receiver'};
 const value={version:1,kind:'CURRENT',audience:expected.audience,challenge:expected.challenge,head:h,issuedAt:990,expiresAt:1010};
 const args={observerPem:pem('observer'),expected,registry,retired,floor:structuredClone(h),now:1000};
 return {registry,retired,h,value,args,run:(v=value,k='observer',extra={})=>verifyCurrent({...args,...extra,packet:pack('CURRENT',v,k)})};
}
test('independent current proof binds challenge, head and registry',()=>{
 const f=fixture(),r=f.run();assert.equal(r.status,'CURRENT_NOT_ADMITTED');assert.equal(r.checkpoint.registryDigest,D(f.registry));
});
test('archive replay, wrong audience, stale proof, incorrect key and missing floor denied',()=>{
 const f=fixture();
 for(const edit of [{challenge:'b'.repeat(64)},{audience:'other'},{expiresAt:1000},{issuedAt:1001}])assert.throws(()=>f.run({...f.value,...edit}));
 assert.throws(()=>f.run(f.value,'machine'),{code:'S2AE_SIGNATURE'});
 assert.throws(()=>f.run(f.value,'observer',{floor:null}));
 assert.throws(()=>f.run(f.value,'observer',{floor:{...f.h,sequence:9}}),{code:'S2AE_ROLLBACK'});
 assert.throws(()=>f.run(f.value,'observer',{floor:{...f.h,registryDigest:'b'.repeat(64)}}),{code:'S2AE_ROLLBACK'});
});
test('pending mutation and quarantined registry cannot open authority',()=>{
 for(const r of [{...reg(),pendingIntents:['pending']},{...reg(),state:'QUARANTINED'}]){
  const f=fixture(),h=head(r);assert.throws(()=>f.run({...f.value,head:h},'observer',{registry:r,floor:h}),{code:'S2AE_QUARANTINE'});
 }
});
test('rotation and retirement require monotonic revision and permanent fingerprint tombstone',()=>{
 const a=reg(),b={...structuredClone(a),revisionRef:'rev-9',credentials:[cred('next',{principal:'fixture'})]},retired=[fp('machine')];
 const args={previous:head(a),next:head(b,retired,9),previousRegistry:a,nextRegistry:b,previousRetired:[],nextRetired:retired};
 assert.equal(validateRegistryChange(args).status,'CHANGE_CANDIDATE_NOT_COMMITTED');
 assert.throws(()=>validateRegistryChange({...args,next:head(b,[],9),nextRetired:[]}),{code:'S2AE_RETIREMENT_LOST'});
 const c={...structuredClone(b),revisionRef:'rev-10',credentials:[cred('machine',{principal:'fixture',keyId:'new-id'})]};
 assert.throws(()=>validateRegistryChange({previous:head(b,retired,9),next:head(c,retired,10),previousRegistry:b,nextRegistry:c,previousRetired:retired,nextRetired:retired}),{code:'S2AE_KEY_RETIRED'});
 assert.throws(()=>validateRegistryChange({...args,next:head(b,retired,10)}),{code:'S2AE_SEQUENCE'});
});
function closureFixture(){
 const r=reg(),h=head(r),b={wireVersion:2,profileDigest:'a'.repeat(64),testId:'test',requestId:'request',operationId:'op',intentFingerprint:'b'.repeat(64),envelopeDigest:'c'.repeat(64),payloadDigest:'d'.repeat(64),ackDigest:'e'.repeat(64),ackRef:'ack',receiverFence:4,providerRun:{workflowId:'1',runId:'2',runAttempt:1,jobId:'3'}};
 const v={version:1,kind:'CLOSURE',outcome:'SYNTHETIC_FINAL',binding:b,authorityHeadDigest:D(h),receiverHeadDigest:'f'.repeat(64),evidenceRef:'closure-proof',noEffectOccurred:true,noFurtherEffect:true,receiverFenceClosed:true,issuedAt:990,expiresAt:1010};
 const args={closurePem:pem('closure'),observerPem:pem('observer'),registryRootPem:pem('root'),registry:r,expected:{binding:structuredClone(b),receiverHeadDigest:v.receiverHeadDigest,outcome:v.outcome},current:h,now:1000};
 return {v,args,run:(v2=v,k='closure',extra={})=>verifyClosure({...args,...extra,packet:pack('CLOSURE',v2,k)})};
}
test('independent closure proof exact ACK/run/fence and no-effect projects without commit',()=>{
 const f=closureFixture();assert.equal(f.run().status,'CLOSURE_VERIFIED_NOT_COMMITTED');assert.equal(f.run().ackDigest,f.v.binding.ackDigest);
});
test('closure rejects same signer role, open fence, stale head, wrong ACK/run and outcome',()=>{
 const f=closureFixture();
 assert.throws(()=>f.run(f.v,'machine',{closurePem:pem('machine')}),{code:'S2AE_ROLE_SEPARATION'});
 assert.throws(()=>f.run(f.v,'observer',{closurePem:pem('observer')}),{code:'S2AE_ROLE_SEPARATION'});
 for(const edit of [{noEffectOccurred:false},{noFurtherEffect:false},{receiverFenceClosed:false},{outcome:'PASS'},{authorityHeadDigest:'0'.repeat(64)},{receiverHeadDigest:'0'.repeat(64)},{expiresAt:1000},{binding:{...f.v.binding,ackDigest:'0'.repeat(64)}},{binding:{...f.v.binding,receiverFence:5}},{binding:{...f.v.binding,providerRun:{...f.v.binding.providerRun,runId:'9'}}}])assert.throws(()=>f.run({...f.v,...edit}));
});
test('signed proof cannot be reused under another signature domain',()=>{
 const f=fixture(),packet=pack('CLOSURE',f.value,'observer');assert.throws(()=>verifyCurrent({...f.args,packet}),{code:'S2AE_SIGNATURE'});
});
