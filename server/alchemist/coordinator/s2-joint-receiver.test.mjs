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
import {createS2StateTree,createS2WitnessBackend} from './s2-witness-backend.mjs';
const witnessDir=process.env.GAS7_IAM_S2_WITNESS_PIN_DIR;assert.ok(witnessDir,'IAM witness pin required');
const {createWitnessJournalV2}=await import(pathToFileURL(resolve(witnessDir,'witness_journal_v2.mjs')).href);
const {wire:witnessWire}=await import(pathToFileURL(resolve(witnessDir,'node_verifier.mjs')).href);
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
function fixture(witnessed=false){
 let time=1000,state=clone(f.expected.empty),floor=clone(initialHead),latest=clone(initialHead),observed=clone(initialHead);
 let metadata={revision:0,nextFence:4,floor:clone(floor),challenges:[],messages:[],permits:[],receipts:[],markerIds:[],admission:null,pending:null,markerLink:null,domainHeld:false,closure:null};
 let challenge=null,missing=false,lose=false,deny=false,changeAtCommit=false,markerAllowed=true,providerAllowed=true,providerRun=clone(run),badReadback=false,failNextReadback=false,freezeChallenge=false,markerFault=null,gateOpen=false,gateChangedAtCommit=false,gateObservation=null;
 const anchor=()=>({namespace,revision:state.revision,stateDigest:D(state),anchorRef:'anchor-'+state.revision});
 const verifier=()=>new MachineVerifier({registryRootPem:trust.registryRootPem,expectedAudience:'fixture-receiver',wireVersion:2,clock:()=>time});
 const receiver=()=>createS2JointReceiver({contract:c,adapter:createS2GithubAdapter(c),createExchange:createS2SyntheticExchange,iam,verifier:verifier(),profile:f.profile,namespace,trust,clockSec:()=>time});
 let active=false,rawCommit;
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
    commitGuarded:rawCommit=async x=>{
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
 // Controlled in-memory model: separate witness and registry, independently pinned
 // provenance and witness highwater. No actual provider guarantees are asserted.
 let wrapped=backend,model=null;
 if(witnessed){
  const leaves=new Map(),tree=createS2StateTree({contract:c,namespace,leaves:{put:(d,x)=>{if(leaves.has(d))assert.deepEqual(leaves.get(d),x);else leaves.set(d,clone(x))},get:d=>leaves.has(d)?clone(leaves.get(d)):undefined}});
  const initial=tree.make({revision:0,authority:{registryPacket,retired:[],floor:initialHead,latestHead:initialHead,currentProof:null,challenge:null},security:metadata,business:{anchor:anchor(),state},evidence:{},history:{previous:null,previousReceiptDigest:null,kind:'GENESIS',requestDigest:null,authorizationDigest:null}});
  let obs={head:tree.head(initial),state:initial,receipt:null};
  let w={version:2,namespace,sequence:0,phase:'READY',head:obs.head,lastResolution:null},highwater=D(w);
  let providerBinding={repo:'fixture-registry',ref:'fixture-main',oid:'0'.repeat(40),head:obs.head,receiptDigest:null};
  let trustedBinding=D(providerBinding),writes=0,loseClaim=false,loseStore=false,loseFinish=false,loseCancel=false,denyStore=false,expireStore=false,recoveryAllowed=false,recoveryExpiry=0,corruptOid=false;
  const witness={readCurrent:async()=>{assert.equal(D(w),highwater,'independent witness floor');return clone(w)},cas:async(expected,next,{expiresAt})=>{
   if(D(w)!==expected||D(w)!==highwater||next.sequence!==w.sequence+1||(expiresAt!==null&&time>=expiresAt))return false;
   if(expiresAt===null&&(!recoveryAllowed||time>=recoveryExpiry))return false;
   w=clone(next);highwater=D(w);
   if(loseClaim&&w.phase==='PENDING'&&w.attempt){loseClaim=false;throw Error('lost claim')}
   if(loseFinish&&w.phase==='READY'){loseFinish=false;throw Error('lost finish')}
   return true;
  }};
  function publish(root,receipt){
   const oldOid=providerBinding.oid;
   obs={head:tree.head(root),state:clone(root),receipt:clone(receipt)};
   providerBinding={repo:'fixture-registry',ref:'fixture-main',previousOid:oldOid,oid:D([oldOid,obs.head,receipt]).slice(0,40),head:obs.head,receiptDigest:D(receipt)};
   trustedBinding=D(providerBinding);writes++;
  }
  function validatePlan(p,root){
   const d=tree.open(root);return sameFixture(tree.head(root),p.next)&&sameFixture(obs.head,p.previous)&&sameFixture(d.history.previous,p.previous)&&d.history.requestDigest===p.requestDigest&&d.history.authorizationDigest===p.authorizationDigest&&d.history.kind===p.kind&&D(d.evidence.request)===p.requestDigest&&D({version:1,kind:p.kind,requestDigest:p.requestDigest,evidenceDigest:root.evidence,expiresAt:p.expiresAt})===p.authorizationDigest;
  }
  const store={readCurrent:async()=>clone(obs),commitClaimed:async({expectedHead,witnessDigest,claim,plan,nextState})=>{
   if(expireStore)time=plan.expiresAt;
   if(denyStore||time>=plan.expiresAt||D(w)!==witnessDigest||!sameFixture(w.attempt,claim)||w.cancel!==null||!sameFixture(obs.head,expectedHead)||!validatePlan(plan,nextState))return false;
   const d=tree.open(nextState),e=d.evidence;
   // Re-check the raw signed command against the current authority; prior
   // receiver projections alone do not authorize a modeled write.
   const a=authority(),current=iam.currentForTransaction({...a,...trust,now:time});
   const packet={...e.messagePacket,registryPacket:a.registryPacket,checkpoint:current.checkpoint};
   const verified=iam.verifyGasMessage({verifier:verifier(),profile:f.profile,packet}).verified;
   if(verified.envelopeDigest!==e.request.actionDigest||D(current.head)!==e.request.expectedAuthorityHeadDigest||current.challenge!==e.request.challenge)return false;
   if(e.transitionPacket){
    const transition={namespace,expectedAnchor:e.request.expectedAnchor,nextRevision:d.business.state.revision,nextDigest:D(d.business.state)};
    iam.verifyMutationPair({verifier:verifier(),profile:f.profile,messagePacket:packet,transitionPacket:{...e.transitionPacket,registryPacket:a.registryPacket,checkpoint:current.checkpoint},transition,anchor:e.request.expectedAnchor,nextState:d.business.state,planTime:e.request.planTime});
   }
   const result=await rawCommit({request:e.request,requestDigest:plan.requestDigest,nextState:d.business.state,nextMetadata:d.security,evidence:e,markerAuth:e.markerProjection});
   if(result.kind!=='COMMITTED')return false;
   publish(nextState,{intent:D(plan),outcome:'COMMITTED',attemptId:claim.id,requestDigest:plan.requestDigest,authorizationDigest:plan.authorizationDigest,committedAt:time});
   if(loseStore){loseStore=false;throw Error('lost store')}
   return true;
  },cancelClaimed:async({expectedHead,witnessDigest,originalClaim,plan,cancel,nextState})=>{
   if(D(w)!==witnessDigest||!sameFixture(w.cancel,cancel)||!sameFixture(w.attempt,originalClaim)||!sameFixture(obs.head,expectedHead)||time>=cancel.plan.expiresAt)return false;
   const d=tree.open(nextState),old=tree.open(obs.state);
   if(!['STATUS','DUPLICATE'].includes(plan.kind)||!sameFixture(d.business,old.business)||!sameFixture(d.security,old.security)||!sameFixture(d.authority,old.authority)||d.history.kind!=='CANCELLED_READ'||d.history.authorizationDigest!==cancel.plan.authorizationDigest||D(d.evidence.cancellationAuthorization)!==cancel.plan.authorizationDigest)return false;
   publish(nextState,{intent:D(plan),outcome:'CANCELLED_READ',attemptId:cancel.attemptId,requestDigest:plan.requestDigest,authorizationDigest:cancel.plan.authorizationDigest,committedAt:time});
   if(loseCancel){loseCancel=false;throw Error('lost cancel')}
   return true;
  }};
  async function verifyObservation(o){
   const b=corruptOid?{...providerBinding,oid:'f'.repeat(40)}:providerBinding;
   return D(b)===trustedBinding&&sameFixture(b.head,o.head)&&b.receiptDigest===(o.receipt===null?null:D(o.receipt));
  }
  const authorize=(p,s,n)=>validatePlan(p,n)&&time<p.expiresAt&&!deny&&sameFixture(s.head,p.previous);
  wrapped=createS2WitnessBackend({mode:'CONTROLLED_SYNTHETIC',contract:c,namespace,profileExpiresAt:f.profile.expiresAt,clock:()=>time,tree,backend,witness,store,verifyObservation,createWitnessJournalV2,authorizePrepare:async(...a)=>authorize(...a),authorizeCommit:async(...a)=>authorize(...a),authorizeCancel:async(w,s,p,n)=>tree.open(n).evidence.cancellationAuthorization.kind==='FIXTURE_CANCEL'&&time<p.expiresAt,authorizeRecovery:async()=>recoveryAllowed&&time<recoveryExpiry,verifyCommitted:async o=>verifyObservation(o),nextBusinessAnchor:(old,next)=>({namespace,revision:next.revision,stateDigest:D(next),anchorRef:'anchor-'+next.revision})});
  model={tree,wrapped,head:()=>clone(obs.head),root:()=>clone(obs.state),witness:()=>clone(w),writes:()=>writes,loseClaim:()=>loseClaim=true,loseStore:()=>loseStore=true,loseFinish:()=>loseFinish=true,loseCancel:()=>loseCancel=true,denyStore:()=>denyStore=true,expireStore:()=>expireStore=true,allowRecovery:()=>{recoveryAllowed=true;recoveryExpiry=time+10},corruptOid:()=>corruptOid=true,deleteLeaf:()=>leaves.delete(obs.state.security),rollbackWitness:old=>w=clone(old)};
 }
 const send=(n,extra={})=>receiver().execute(wrapped,{kind:'MESSAGE',messagePacket:clone(packets[n]),...extra});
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
 return {hello,ack,marker,final,send,closure,model,get state(){return clone(state)},get meta(){return clone(metadata)},get anchor(){return anchor()},time:x=>time=x,lose:x=>lose=x,deny:x=>deny=x,missing:x=>missing=x,changeAtCommit:x=>changeAtCommit=x,markerAllowed:x=>markerAllowed=x,markerFault:x=>markerFault=x,gateOpen:x=>gateOpen=x,gateChangedAtCommit:x=>gateChangedAtCommit=x,providerAllowed:x=>providerAllowed=x,providerRun:x=>providerRun=x,freezeChallenge:x=>freezeChallenge=x,failReadback:x=>failNextReadback=x,clearReadback:()=>badReadback=false,staleFloor:()=>floor={...floor,sequence:floor.sequence+1},latestOnly:()=>latest={...latest,sequence:latest.sequence+1}};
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

test('Witness v2 exact pin, actual signed receiver, full-tree revision and unchanged business anchors',async()=>{
 const x=fixture(true),m=x.model;assert.equal(m.head().revision,0);assert.equal(witnessWire.digest(m.root()),D(m.root()));
 await x.hello();const a=x.anchor;await x.ack();await x.send('status');assert.deepEqual(x.anchor,a);assert.equal(m.head().revision,3);
 x.time(1001);await x.marker();assert.equal(x.meta.domainHeld,true);await x.final();assert.equal(x.meta.domainHeld,false);
 await x.send('status');assert.equal(m.head().revision,6);assert.equal(x.state.revision,2);assert.equal(m.writes(),6);assert.equal(m.witness().phase,'READY');
 assert.equal(m.tree.open(m.root()).history.kind,'DUPLICATE');assert.equal(m.head().ref,'state-'+m.head().digest);
});
test('Witness lost claim blocks all normal receiver calls; never resubmits',async()=>{
 const x=fixture(true),m=x.model;m.loseClaim();await assert.rejects(x.hello(),/lost claim/);assert.equal(m.writes(),0);
 await assert.rejects(x.hello());await assert.rejects(x.send('status'));assert.equal(m.writes(),0);assert.equal((await m.wrapped.inspectPending()).result,'PREDECESSOR_UNRESOLVED');
});
test('Witness lost store result requires exact reconciliation, then fresh duplicate',async()=>{
 const x=fixture(true),m=x.model;m.loseStore();await assert.rejects(x.hello(),/lost store/);assert.equal(m.writes(),1);
 await assert.rejects(x.hello());assert.equal(m.writes(),1);await m.wrapped.finishPending(m.witness().intent);
 const d=await x.send('hello');assert.equal(d.kind,'DUPLICATE_COMMITTED_RECEIPT');assert.equal(m.writes(),2);assert.equal(x.state.revision,1);
});
test('Witness lost final readback yields no external result even though READY committed',async()=>{
 const x=fixture(true),m=x.model;m.loseFinish();await assert.rejects(x.hello(),/lost finish/);assert.equal(m.witness().phase,'READY');assert.equal(m.writes(),1);
 const d=await x.send('hello');assert.equal(d.kind,'DUPLICATE_COMMITTED_RECEIPT');assert.equal(x.state.revision,1);
});
test('Witness expiry and current authority change at modeled serialization fail closed',async()=>{
 for(const mode of ['expire','authority']){
  const x=fixture(true),m=x.model;if(mode==='expire')m.expireStore();else x.changeAtCommit(true);
  await assert.rejects(x.hello());assert.equal(m.writes(),0);assert.equal(m.witness().phase,'PENDING');await assert.rejects(x.send('status'));
 }
});
test('Witness read cancellation is monotonic; lost cancellation response reconciles only exact alternate receipt',async()=>{
 const x=fixture(true),m=x.model;m.loseClaim();await assert.rejects(x.send('status'));const intent=m.witness().intent;
 m.loseCancel();await assert.rejects(m.wrapped.cancelRead(intent,{authorization:{kind:'FIXTURE_CANCEL'},expiresAt:1010}),/lost cancel/);
 assert.equal(m.writes(),1);assert.equal(x.state.revision,0);assert.equal(x.meta.revision,0);await m.wrapped.finishPending(intent);
 assert.equal(m.tree.open(m.root()).history.kind,'CANCELLED_READ');assert.equal(m.head().revision,1);
 await x.hello();assert.equal(m.head().revision,2);
});
test('Witness historical reconciliation requires fresh separate recovery and cannot authorize new effect',async()=>{
 const x=fixture(true),m=x.model;m.loseStore();await assert.rejects(x.hello());const intent=m.witness().intent;x.time(1100);
 await assert.rejects(m.wrapped.finishPending(intent));await assert.rejects(m.wrapped.finishPending(intent,{recovery:true}));m.allowRecovery();
 const r=await m.wrapped.finishPending(intent,{recovery:true});assert.equal(r.kind,'RECONCILED_NOT_ADMITTED');assert.equal(m.writes(),1);
});
test('Witness root leaf, detached provider OID and independent floor mismatch deny reads',async()=>{
 for(const mode of ['leaf','oid','floor']){
  const x=fixture(true),m=x.model,old=m.witness();await x.hello();
  if(mode==='leaf')m.deleteLeaf();else if(mode==='oid')m.corruptOid();else m.rollbackWitness(old);
  await assert.rejects(x.send('status'));assert.equal(m.writes(),1);
 }
});
test('State tree rejects oversized UTF-8 leaf and wrong logical ref',()=>{
 const x=fixture(true),m=x.model;assert.throws(()=>m.tree.bounded(Array(40).fill('я'.repeat(3000))),/S2T_BYTES/);
 const root=m.root();root.namespace='wrong';assert.throws(()=>m.tree.head(root),/S2T_ROOT/);
});
test('Witness marker/final preserve actual signed marker approval and current closure guard',async()=>{
 const x=fixture(true),m=x.model;await x.hello();await x.ack();x.time(1001);x.markerFault('wrong-approval');await assert.rejects(x.marker());assert.equal(m.writes(),2);
 x.markerFault(null);await x.marker();x.gateChangedAtCommit(true);await assert.rejects(x.final());assert.equal(m.writes(),3);assert.equal(x.meta.domainHeld,true);assert.equal(m.witness().phase,'PENDING');
});
