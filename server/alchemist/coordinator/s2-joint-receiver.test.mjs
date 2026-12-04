import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign,randomBytes,createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createCf1Contract} from './cf1-contract.mjs';
import {createS2GithubAdapter} from './s2-github-adapter.mjs';
import {createS2SyntheticExchange} from './s2-synthetic-exchange.mjs';
import {createS2JointReceiver} from './s2-joint-receiver.mjs';
const dir=process.env.GAS7_IAM_S2_JOINT_PIN_DIR;assert.ok(dir,'IAM joint pin required');
const load=n=>import(pathToFileURL(resolve(dir,n)).href);
const iam={...await load('joint_v2_contract.mjs'),...await load('gas7_projection.mjs'),...await load('marker_authorization.mjs')};
const {MachineVerifier,wire,signPacket,fingerprint,sha256}=await load('node_verifier.mjs');
const {createWire}=await load('wire.mjs');
const w2=createWire(sha256,{version:2});
const {signingInput}=await load('authority_evidence.mjs');
const f=JSON.parse(readFileSync(resolve(dir,'golden-v2.json'),'utf8'));
const c=createCf1Contract(s=>createHash('sha256').update(s,'utf8').digest('hex')),D=c.digest,clone=structuredClone,sameFixture=(a,b)=>D(a)===D(b);
const observer=generateKeyPairSync('rsa',{modulusLength:2048}),closer=generateKeyPairSync('rsa',{modulusLength:2048}),rootKey=generateKeyPairSync('rsa',{modulusLength:2048}),authorizer=generateKeyPairSync('rsa',{modulusLength:2048});
const pem=k=>k.publicKey.export({format:'pem',type:'spki'});
const trust={observerPem:pem(observer),closurePem:pem(closer),registryRootPem:pem(rootKey)};
const signed=(kind,value,key)=>({value,signature:sign('RSA-SHA256',Buffer.from(signingInput(kind,value)),key.privateKey).toString('base64url')});
const namespace='fixture-namespace',reg=clone(f.registryPacket.value);
reg.authorizers=reg.authorizers.map(k=>({...k,publicKey:pem(authorizer),fingerprint:fingerprint(pem(authorizer))}));
const registryPacket=signPacket('REGISTRY',reg,rootKey.privateKey,w2);
const packets=Object.fromEntries(Object.entries(f.packets).map(([name,p])=>[name,{...clone(p),permitPacket:signPacket('PERMIT',{...p.permitPacket.value,registryDigest:D(reg)},authorizer.privateKey,w2)}]));
const initialHead={namespace:'fixture-authority',sequence:8,epoch:reg.epoch,revisionRef:reg.revisionRef,registryDigest:D(reg),retirementDigest:D([]),pendingDigest:D([]),state:'READY'};
const run={workflowId:f.profile.workflowId,runId:'12',runAttempt:1,jobId:'34'};
function fixture(){
 let time=1000,state=clone(f.expected.empty),floor=clone(initialHead),latest=clone(initialHead),observed=clone(initialHead);
 let metadata={revision:0,nextFence:4,floor:clone(floor),challenges:[],messages:[],permits:[],receipts:[],markerIds:[],admission:null,pending:null,markerLink:null,domainHeld:false,closure:null};
 let challenge=null,missing=false,lose=false,deny=false,changeAtCommit=false,markerAllowed=true,providerAllowed=true,providerRun=clone(run),badReadback=false,failNextReadback=false,freezeChallenge=false,markerFault=null,gateOpen=false,gateChangedAtCommit=false,gateObservation=null;
 const anchor=()=>({namespace,revision:state.revision,stateDigest:D(state),anchorRef:'anchor-'+state.revision});
 const verifier=()=>new MachineVerifier({registryRootPem:trust.registryRootPem,expectedAudience:'fixture-receiver',wireVersion:2,clock:()=>time});
 const receiver=()=>createS2JointReceiver({contract:c,adapter:createS2GithubAdapter(c),createExchange:createS2SyntheticExchange,iam,verifier:verifier(),profile:f.profile,namespace,trust,clockSec:()=>time});
 let active=false;
 const authority=()=>({currentProof:signed('CURRENT',{version:1,kind:'CURRENT',audience:challenge.audience,challenge:challenge.value,head:observed,issuedAt:time,expiresAt:time+20},observer),registryPacket:clone(registryPacket),retired:[],floor:clone(floor),challenge:clone(challenge),latestHead:clone(latest)});
 function markerPackets(binding){
   const fence={version:1,kind:'FENCE_CLOSED',bindingDigest:D(binding),gateDigest:'b'.repeat(64),fenceClosureRef:'fixture-independent-closed-fence',noEffectOccurred:true,noFurtherEffect:true,receiverFenceClosed:true,issuedAt:time,expiresAt:time+10};
   const fencePacket=signed('FENCE_CLOSED',fence,markerFault==='wrong-fence-signer'?authorizer:closer);
   const permit={version:1,kind:'MARKER_PERMIT',purpose:'SYNTHETIC_I1',decision:'ALLOW',authorizationId:markerFault==='reused-id'?binding.messagePermitId:'marker-auth-1',approvalRef:markerFault==='wrong-approval'?'wrong-approval':packets.final.permitPacket.value.approvalRef,keyId:reg.authorizers[0].keyId,keyVersion:reg.authorizers[0].keyVersion,bindingDigest:markerFault==='wrong-binding'?'f'.repeat(64):D(binding),fenceProofDigest:D(fencePacket),issuedAt:time,expiresAt:time+10};
   gateObservation={namespace,operationId:metadata.admission.operationId,receiverFence:binding.receiverFence,fenceClosureRef:fence.fenceClosureRef,gateDigest:fence.gateDigest,state:'IRREVERSIBLY_CLOSED',effectCount:0,domainHeld:true};
   return {fencePacket,markerPacket:signed('MARKER_PERMIT',permit,markerFault==='wrong-marker-signer'?closer:authorizer),fenceObservation:gateOpen?{...gateObservation,state:'OPEN'}:clone(gateObservation)};
 }
 const backend={transaction:async fn=>{
   assert.equal(active,false);active=true;
   if(!freezeChallenge||!challenge)challenge={state:'ISSUED',value:randomBytes(32).toString('hex'),namespace:latest.namespace,audience:'fixture-receiver',expiresAt:time+20};
   try{return await fn({
    readVerifiedState:async()=>missing?null:{kind:'CURRENT',proofRef:'fixture-read',state:clone(state),anchor:anchor(),metadata:clone(metadata),metadataDigest:badReadback&&metadata.revision>0?'0'.repeat(64):D(metadata)},
    readCurrentAuthority:async()=>authority(),
    verifyProviderBinding:async binding=>providerAllowed?{status:'VERIFIED_PROVIDER_BINDING',bindingDigest:D(binding),proofRef:'fixture-provider',providerRun:clone(providerRun),expiresAt:time+10}:null,
    readMarkerEvidence:async binding=>markerAllowed?markerPackets(binding):null,
    readClosedFence:async()=>gateOpen?{...gateObservation,state:'OPEN'}:clone(gateObservation),
    commitGuarded:async x=>{
      const r=x.request;
      if(changeAtCommit){latest={...latest,sequence:latest.sequence+1};return {kind:'DENIED'};}
      if(deny||r.expectedMetadataDigest!==D(metadata)||D(r.expectedAnchor)!==D(anchor())||r.expectedAuthorityHeadDigest!==D(latest)||r.expectedFloorDigest!==D(floor)||r.challenge!==challenge.value||challenge.state!=='ISSUED'||time>=r.expiresAt||r.nextDigest!==D(x.nextState)||r.nextMetadataDigest!==D(x.nextMetadata)||x.requestDigest!==D(r))return {kind:'DENIED'};
      // Independently reverify raw marker packets and current gate at commit.
      if(r.mode==='CLOSURE_PENDING'){
        const ev=x.evidence.markerEvidence;
        if(!ev||D(ev)!==r.markerEvidenceDigest||!gateObservation)return {kind:'DENIED'};
        try{
          const checked=iam.verifyMarkerAuthorization({...ev,authority:authority(),fenceObservation:gateChangedAtCommit?{...gateObservation,effectCount:1}:clone(gateObservation),trust,verifier:verifier(),profile:f.profile,admission:metadata.admission,now:time});
          if(!sameFixture(checked,x.markerAuth)||ev.binding.expectedMetadataDigest!==D(metadata)||!sameFixture(ev.binding.expectedAnchor,anchor()))return {kind:'DENIED'};
        }catch{return {kind:'DENIED'};}
      }
      if(x.nextState.revision===2&&state.revision===1&&(!gateObservation||gateOpen||gateChangedAtCommit))return {kind:'DENIED'};
      // Fixture only, serialized in memory. Not a real independent backend.
      if(x.nextState.revision!==state.revision)assert.equal(x.nextState.revision,state.revision+1);
      state=clone(x.nextState);metadata=clone(x.nextMetadata);floor=clone(metadata.floor);challenge.state='CONSUMED';
      if(failNextReadback){badReadback=true;failNextReadback=false;}
      if(lose)throw Error('lost commit response');
      return {kind:'COMMITTED',requestDigest:x.requestDigest,proofRef:'fixture-commit'};
    }
   })}finally{active=false}
 }};
 const send=(n,extra={})=>receiver().execute(backend,{kind:'MESSAGE',messagePacket:clone(packets[n]),...extra});
 const hello=()=>send('hello',{transitionPacket:clone(packets.helloTransition),planTime:1000});
 const ack=()=>send('ack');
 const marker=()=>send('final',{kind:'CLOSURE_PENDING'});
 function closure(){
   const v=verifier();
   const packet={...clone(packets.final),registryPacket,checkpoint:{...f.checkpoint,registryDigest:D(reg),observedAt:time}};
   const x=iam.verifyGasMessage({verifier:v,profile:f.profile,packet});
   const expected=iam.closureExpectation({verifiedFinal:x.verified,finalMessage:x.message,admission:metadata.admission,anchor:anchor(),pending:metadata.pending});
   return signed('CLOSURE',{version:1,kind:'CLOSURE',outcome:expected.outcome,binding:expected.binding,authorityHeadDigest:D(latest),receiverHeadDigest:expected.receiverHeadDigest,evidenceRef:'fixture-closure',noEffectOccurred:true,noFurtherEffect:true,receiverFenceClosed:true,issuedAt:time,expiresAt:time+20},closer);
 }
 const final=(proof=closure())=>send('final',{transitionPacket:clone(packets.finalTransition),planTime:1001,closurePacket:proof});
 return {hello,ack,marker,final,send,closure,get state(){return clone(state)},get meta(){return clone(metadata)},get anchor(){return anchor()},time:x=>time=x,lose:x=>lose=x,deny:x=>deny=x,missing:x=>missing=x,changeAtCommit:x=>changeAtCommit=x,markerAllowed:x=>markerAllowed=x,markerFault:x=>markerFault=x,gateOpen:x=>gateOpen=x,gateChangedAtCommit:x=>gateChangedAtCommit=x,providerAllowed:x=>providerAllowed=x,providerRun:x=>providerRun=x,freezeChallenge:x=>freezeChallenge=x,failReadback:x=>failNextReadback=x,clearReadback:()=>badReadback=false,staleFloor:()=>floor={...floor,sequence:floor.sequence+1},latestOnly:()=>latest={...latest,sequence:latest.sequence+1}};
}
test('exact IAM v2 pin, HELLO/ACK/STATUS/marker/FINAL reproduce fixed business vectors',async()=>{
 const x=fixture();assert.equal(D(f.expected.empty),f.transitions.hello.expectedAnchor.stateDigest);
 const h=await x.hello();assert.deepEqual(h.value,f.expected.after.exchange.ack);assert.deepEqual(x.state,f.expected.after);
 assert.equal(x.meta.domainHeld,true);assert.equal(x.meta.admission.receiverFence,4);
 const a=x.anchor;await x.ack();assert.deepEqual(x.anchor,a);assert.deepEqual(x.meta.admission.providerRun,run);
 const status=await x.send('status');assert.equal(status.value.kind,'FOUND');assert.equal(status.value.finalReceipt,null);assert.deepEqual(x.anchor,a);
 x.time(1001);await x.marker();assert.equal(x.meta.pending.kind,'CLOSURE_PENDING');assert.equal(x.meta.domainHeld,true);assert.deepEqual(x.anchor,a);assert.ok(!x.meta.permits.some(r=>r.id==='permit-final'));
 const end=await x.final();assert.deepEqual(end.value,f.expected.completed.exchange.final);assert.deepEqual(x.state,f.expected.completed);assert.equal(x.meta.domainHeld,false);assert.equal(x.meta.pending,null);assert.ok(x.meta.closure.proof.signature);
 const dup=await x.send('status');assert.equal(dup.kind,'DUPLICATE_COMMITTED_RECEIPT');assert.deepEqual(dup.value,status.value);assert.equal(x.state.revision,2);assert.equal(x.meta.challenges.length,6);
});
test('lost HELLO/FINAL responses resolve exact receipts, no repeated transition',async()=>{
 const x=fixture();x.lose(true);await assert.rejects(x.hello(),/lost commit response/);x.lose(false);
 const d=await x.send('hello');assert.equal(d.kind,'DUPLICATE_COMMITTED_RECEIPT');assert.deepEqual(d.value,f.expected.after.exchange.ack);assert.equal(x.state.revision,1);
 await x.ack();x.time(1001);await x.marker();const proof=x.closure();x.lose(true);await assert.rejects(x.final(proof),/lost commit response/);x.lose(false);
 const z=await x.send('final');assert.equal(z.kind,'DUPLICATE_COMMITTED_RECEIPT');assert.deepEqual(z.value,f.expected.completed.exchange.final);assert.equal(x.state.revision,2);
});
test('separate marker authorization, provider identity and closure exact binding keep domain held',async()=>{
 const x=fixture();await x.hello();x.providerAllowed(false);await assert.rejects(x.ack(),/JOINT_PROVIDER_REQUIRED/);x.providerAllowed(true);await x.ack();x.time(1001);
 await assert.rejects(x.final(null),/JOINT_CLOSURE_PENDING_REQUIRED/);
 x.markerAllowed(false);await assert.rejects(x.marker(),/JOINT_MARKER_AUTH_REQUIRED/);x.markerAllowed(true);await x.marker();
 const p=x.closure();x.providerRun({...run,runId:'99'});await assert.rejects(x.final(p),/JOINT_PROVIDER_CONFLICT/);x.providerRun(run);
 const bad=clone(p);bad.value.binding.ackRef='wrong';await assert.rejects(x.final(bad));assert.equal(x.meta.domainHeld,true);
 x.deny(true);await assert.rejects(x.final(p),/JOINT_COMMIT_UNKNOWN/);assert.equal(x.state.revision,1);assert.equal(x.meta.domainHeld,true);
 x.deny(false);await x.final(p);assert.equal(x.meta.domainHeld,false);
});
test('latest/floor mismatch, missing state, replayed challenge, wrong permit and concurrent authority change deny',async()=>{
 for(const mode of ['missing','staleFloor','latestOnly','changeAtCommit']){
   const x=fixture();x[mode](true);await assert.rejects(x.hello());assert.equal(x.state.revision,0);
 }
 const x=fixture();await assert.rejects(x.send('hello',{transitionPacket:f.packets.finalTransition,planTime:1000}));assert.equal(x.state.revision,0);
 await x.hello();x.freezeChallenge(true);await assert.rejects(x.send('status'));assert.equal(x.state.revision,1);
});
test('STATUS on missing admission is read-only and its duplicate never changes historical snapshot',async()=>{
 const x=fixture(),a=x.anchor;const s=await x.send('status');assert.deepEqual(s.value,{kind:'NOT_FOUND_UNPROVEN'});assert.deepEqual(x.anchor,a);await x.hello();const d=await x.send('status');assert.deepEqual(d.value,s.value);assert.equal(x.state.revision,1);
});

test('lost marker response leaves the domain held and final requires the committed marker',async()=>{
 const x=fixture();await x.hello();await x.ack();x.time(1001);
 x.lose(true);await assert.rejects(x.marker(),/lost commit response/);x.lose(false);
 assert.equal(x.state.revision,1);assert.equal(x.meta.pending.kind,'CLOSURE_PENDING');assert.equal(x.meta.domainHeld,true);
 await assert.rejects(x.marker(),/JOINT_MARKER_STATE/);
 const status=await x.send('status');assert.equal(status.value.finalReceipt,null);
 await x.final();assert.equal(x.state.revision,2);assert.equal(x.meta.domainHeld,false);
});
test('expired closure proof cannot release domain even with still-current signed message and transition',async()=>{
 const x=fixture();await x.hello();await x.ack();x.time(1001);await x.marker();
 const old=x.closure();x.time(1022);
 await assert.rejects(x.final(old),{code:'S2AE_FRESHNESS'});
 assert.equal(x.meta.domainHeld,true);assert.equal(x.state.revision,1);
 await x.final();assert.equal(x.meta.domainHeld,false);
});
test('commit without verified readback yields no receipt, current lookup recovers saved result',async()=>{
 const x=fixture();x.failReadback(true);await assert.rejects(x.hello(),/JOINT_STATE_UNKNOWN/);
 x.clearReadback();assert.equal(x.state.revision,1);
 const r=await x.send('status');assert.deepEqual(r.value.ackReceipt,f.expected.after.exchange.ack);
 assert.equal(x.state.revision,1);
});

test('IAM signed marker evidence: wrong signer, binding, approval and reused ID denied',async()=>{
 const x=fixture();await x.hello();await x.ack();x.time(1001);
 for(const fault of ['wrong-fence-signer','wrong-marker-signer','wrong-binding','wrong-approval','reused-id']){
   x.markerFault(fault);await assert.rejects(x.marker());assert.equal(x.meta.pending,null);assert.equal(x.meta.domainHeld,true);
 }
 x.markerFault(null);await x.marker();
 assert.ok(x.meta.markerLink.evidence.markerPacket.signature);
 assert.ok(x.meta.markerLink.evidence.fencePacket.signature);
 assert.equal(D(x.meta.markerLink.evidence),x.meta.markerLink.evidenceDigest);
 assert.equal(x.state.revision,1);await x.final();
 assert.ok(x.meta.closure.markerLink.evidence.markerPacket.signature);
 assert.equal(x.meta.domainHeld,false);
});
test('independent gate must be closed at marker commit and final, not merely asserted by signed proof',async()=>{
 const x=fixture();await x.hello();await x.ack();x.time(1001);
 x.gateOpen(true);await assert.rejects(x.marker(),{code:'S2M_GATE'});
 x.gateOpen(false);x.gateChangedAtCommit(true);await assert.rejects(x.marker(),/JOINT_COMMIT_UNKNOWN/);
 assert.equal(x.meta.pending,null);assert.equal(x.meta.domainHeld,true);
 x.gateChangedAtCommit(false);await x.marker();const proof=x.closure();
 x.gateOpen(true);await assert.rejects(x.final(proof),/JOINT_CLOSED_FENCE_REQUIRED/);assert.equal(x.meta.domainHeld,true);
 x.gateOpen(false);x.gateChangedAtCommit(true);await assert.rejects(x.final(proof),/JOINT_COMMIT_UNKNOWN/);
 x.gateChangedAtCommit(false);await x.final(proof);assert.equal(x.meta.domainHeld,false);
});
