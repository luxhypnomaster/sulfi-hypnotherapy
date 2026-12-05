import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {createCf1Contract} from './cf1-contract.mjs';
import {createS2WireReceiver} from './s2-wire-receiver.mjs';
import {createS2ProviderBinding} from './s2-provider-binding.mjs';
// CI checks out the exact IAM source separately, never copies its crypto.
const pin=process.env.GAS7_IAM_S2_PIN_DIR;
assert.ok(pin,'Pinned IAM checkout required');
const {wire,MachineVerifier,signPacket,fingerprint,verifyAndReserve}=await import(pathToFileURL(resolve(pin,'node_verifier.mjs')).href);
const c=createCf1Contract(s=>createHash('sha256').update(s,'utf8').digest('hex')),T=1000;
const gen=()=>generateKeyPairSync('rsa',{modulusLength:2048,publicExponent:65537});
const root=gen(),gas=gen(),ci=gen(),approval=gen();
const pem=k=>k.publicKey.export({format:'pem',type:'spki'});
const identity=(k,keyId)=>({keyId,keyVersion:1,publicKey:pem(k),fingerprint:fingerprint(pem(k)),status:'ACTIVE',notBefore:1,notAfter:2000});
const binding={scope:{serverId:'test-server',environment:'synthetic-i1'},targetRef:'test-target',releaseSha:'a'.repeat(40),profileRevision:1,policyRevision:2,executor:{executorId:'test-executor',projectRef:'test-project',repositoryId:'1234',workflowRef:'.github/workflows/test.yml',workflowSha:'b'.repeat(40),sourceSha:'c'.repeat(40),jobRef:'test-job',ref:'refs/heads/test/s2'}};
const p={testId:'test-1',requestId:'req-1',operationId:'op-1',intentFingerprint:c.digest({fixture:'synthetic-intent'}),binding,coordinatorEpoch:2,localFence:3,approvalRef:'owner-fixture',principals:{TEST_HELLO:'gas-test',TEST_ACK:'ci-test',TEST_FINAL:'ci-test',TEST_STATUS:'gas-test'}};
function fixture(){
 let now=T,allow=true,close=true,lose=false,missing=false,stale=false,providerAllowed=true,providerRunId="34",statusAllowed=true;
 const registry={version:1,environment:'synthetic-i1',epoch:7,revisionRef:'rev-8',issuedAt:950,expiresAt:1100,state:'READY',pendingIntents:[],credentials:[{...identity(gas,'gas-key'),principal:'gas-test',issuer:'gas',audience:'receiver-test',purpose:'SYNTHETIC_I1',messageTypes:['TEST_HELLO','TEST_STATUS'],binding},{...identity(ci,'ci-key'),principal:'ci-test',issuer:'ci',audience:'receiver-test',purpose:'SYNTHETIC_I1',messageTypes:['TEST_ACK','TEST_FINAL'],binding}],authorizers:[{...identity(approval,'approval-key'),purpose:'SYNTHETIC_I1'}]};
 const provider=createS2ProviderBinding(c);
 const receiver=()=>createS2WireReceiver({contract:c,profile:p,clockSec:()=>now,provider});
 let state=JSON.stringify(receiver().emptyFixture());
 const load=()=>JSON.parse(state),current=()=>({registryPacket:signPacket('REGISTRY',registry,root.privateKey),checkpoint:{state:'READY',environment:registry.environment,epoch:registry.epoch,revisionRef:registry.revisionRef,registryDigest:stale?'0'.repeat(64):wire.digest(registry),pendingIntents:[],observedAt:now}});
 const verifier=new MachineVerifier({registryRootPem:pem(root),expectedAudience:'receiver-test',clock:()=>now});
 const backend={transaction:async fn=>fn({currentAuthority:async()=>current(),readVerifiedState:async()=>missing?null:{kind:'CURRENT',anchorRef:'a-'+load().revision,stateDigest:c.digest(load()),state:load()},verifyProviderBinding:async v=>providerAllowed?{status:'VERIFIED_PROVIDER_BINDING',bindingDigest:c.digest(provider.expected(v)),workflowId:'12',runId:providerRunId,runAttempt:1,jobId:'56',expiresAt:now+10,proofRef:'provider-proof'}:null,verifyStatusRead:async(q,v)=>statusAllowed&&v.authorityEpoch===registry.epoch&&v.registryDigest===wire.digest(registry)?{decision:'ALLOW',queryDigest:c.digest(q),proofRef:'status-proof'}:null,verifySyntheticClosure:async(v,x)=>close?{envelopeDigest:v.envelopeDigest,receiverFence:x.receiverFence,evidenceRef:x.ackRef,noEffectOccurred:true,noFurtherEffect:true,receiverFenceClosed:true,proofRef:'closure'}:null,commitGuarded:async({request,requestDigest,verifiedBinding,providerProofRef,nextState})=>{
   if(!allow||verifiedBinding.envelopeDigest!==request.envelopeDigest||verifiedBinding.permitId!==request.permitId||(["TEST_ACK","TEST_FINAL"].includes(verifiedBinding.messageType)&&providerProofRef!=="provider-proof")||request.authorityEpoch!==registry.epoch||request.authorityRevisionRef!==registry.revisionRef||request.registryDigest!==wire.digest(registry)||request.expiresAt<=now||request.expectedDigest!==c.digest(load())||request.expectedAnchorRef!=='a-'+load().revision||request.nextDigest!==c.digest(nextState)||requestDigest!==c.digest(request))return {kind:'DENIED'};
   state=JSON.stringify(nextState);if(lose)throw Error('lost commit response');
   return {kind:'COMMITTED',requestDigest,stateDigest:request.nextDigest,proofRef:'commit'};
 }})};
 function packet(type,number,evidenceRef=null,patch={},permitPatch={}){
   const isGas=type==='TEST_HELLO'||type==='TEST_STATUS',principal=isGas?'gas-test':'ci-test';
   const payload={testId:p.testId,stage:type,evidenceRef};
   const e={version:1,messageType:type,purpose:'SYNTHETIC_I1',issuer:isGas?'gas':'ci',audience:'receiver-test',principal,keyId:isGas?'gas-key':'ci-key',keyVersion:1,environment:'synthetic-i1',issuedAt:990,expiresAt:1050,messageId:'msg-'+number,payloadDigest:wire.digest(payload),requestId:p.requestId,operationId:p.operationId,intentFingerprint:p.intentFingerprint,binding,authorityEpoch:registry.epoch,authorityRevisionRef:registry.revisionRef,coordinatorEpoch:p.coordinatorEpoch,localFence:p.localFence,receiverFence:type==='TEST_HELLO'?null:1,...patch};
   const permit={version:1,decision:'ALLOW',permitId:'permit-'+number,approvalRef:p.approvalRef,keyId:'approval-key',keyVersion:1,environment:'synthetic-i1',purpose:'SYNTHETIC_I1',audience:e.audience,envelopeDigest:wire.digest(e),authorityEpoch:registry.epoch,authorityRevisionRef:registry.revisionRef,registryDigest:wire.digest(registry),issuedAt:991,expiresAt:1040,...permitPatch};
   return {envelopePacket:signPacket('ENVELOPE',e,isGas?gas.privateKey:ci.privateKey),payload,permitPacket:signPacket('PERMIT',permit,approval.privateKey)};
 }
 return {packet,run:input=>verifyAndReserve({verifier,port:receiver().port(backend),raw:wire.canonical(input)}),verify:input=>verifier.verify({...input,...current()}),resolveStatus:(input,receiptRef)=>backend.transaction(async tx=>receiver().resolveStatus(tx,verifier.verify({...input,...await tx.currentAuthority()}),receiptRef)),load,allow:x=>allow=x,lose:x=>lose=x,close:x=>close=x,missing:x=>missing=x,stale:x=>stale=x,now:x=>now=x,providerAllowed:x=>providerAllowed=x,providerRunId:x=>providerRunId=x,statusAllowed:x=>statusAllowed=x};
}
test('exact IAM pin canonical bytes and real signatures interoperate with GAS7',async()=>{
 assert.equal(wire.canonical({z:'Сульфи',a:[1,true]}),c.canonical({z:'Сульфи',a:[1,true]}));
 assert.equal(wire.digest(binding),c.digest(binding));
 const f=fixture(),hello=f.packet('TEST_HELLO',1);
 const r=await f.run(hello);assert.equal(r.status,'RESERVED_NOT_EXECUTED');
 assert.equal(f.load().exchange.receiverFence,1);
 const ack=await f.run(f.packet('TEST_ACK',2,r.receiptRef));assert.equal(ack.status,'RESERVED_NOT_EXECUTED');
 const end=await f.run(f.packet('TEST_FINAL',3,ack.receiptRef));assert.equal(end.status,'RESERVED_NOT_EXECUTED');
 assert.equal(f.load().exchange.phase,'FINAL_RECORDED');
 const status=await f.run(f.packet('TEST_STATUS',4,end.receiptRef));assert.equal(status.status,'RESERVED_NOT_EXECUTED');
});
test('reconstruction after lost commit, replay permit collision and exact binding',async()=>{
 const f=fixture(),hello=f.packet('TEST_HELLO',1);f.lose(true);await assert.rejects(f.run(hello),/lost commit response/);f.lose(false);
 const duplicate=await f.run(hello);assert.equal(duplicate.status,'DUPLICATE_NOT_EXECUTED');assert.equal(f.load().revision,1);
 await assert.rejects(f.run(f.packet('TEST_ACK',2,duplicate.receiptRef,{}, {permitId:'permit-1'})),/S2C_PERMIT_REPLAY/);
 await assert.rejects(f.run(f.packet('TEST_HELLO',1,null,{expiresAt:1049})),/S2C_MESSAGE_CONFLICT/);
 await assert.rejects(f.run(f.packet('TEST_ACK',2,duplicate.receiptRef,{receiverFence:2})),/S2C_STALE_FENCE/);
 await assert.rejects(f.run(f.packet('TEST_ACK',2,duplicate.receiptRef,{intentFingerprint:'f'.repeat(64)})),/S2C_BINDING/);
 await assert.rejects(f.run(f.packet('TEST_FINAL',3,duplicate.receiptRef)),/S2C_FINAL_ORDER/);
 const ack=await f.run(f.packet('TEST_ACK',2,duplicate.receiptRef));f.close(false);
 await assert.rejects(f.run(f.packet('TEST_FINAL',3,ack.receiptRef)),/S2C_CLOSURE_REQUIRED/);
 f.close(true);f.allow(false);await assert.rejects(f.run(f.packet('TEST_FINAL',3,ack.receiptRef)),/S2C_COMMIT_UNKNOWN/);
 assert.equal(f.load().exchange.phase,'ACK_RECORDED');
});
test('invalid signature, stale checkpoint, absent state and expiry denied',async()=>{
 const f=fixture(),hello=f.packet('TEST_HELLO',1);
 const tampered=structuredClone(hello);tampered.payload.testId='other';await assert.rejects(f.run(tampered),{code:'S2_PAYLOAD_DIGEST'});
 f.stale(true);await assert.rejects(f.run(hello),{code:'S2_CURRENT_AUTHORITY'});f.stale(false);
 f.missing(true);await assert.rejects(f.run(hello),/S2C_STATE_UNKNOWN/);f.missing(false);
 f.now(1040);await assert.rejects(f.run(hello),{code:'S2_FRESHNESS'});assert.equal(f.load().revision,0);
});
test('D requires separate verified provider correlation, wire identity alone insufficient',()=>{
 const f=fixture(),v=f.verify(f.packet('TEST_ACK',2,'receipt')),a=createS2ProviderBinding(c);
 const b=a.expected(v),proof={status:'VERIFIED_PROVIDER_BINDING',bindingDigest:c.digest(b),workflowId:'12',runId:'34',runAttempt:1,jobId:'56',expiresAt:1030,proofRef:'provider-proof'};
 assert.throws(()=>a.callback(v,null,T),/S2D_PROVIDER_PROOF_REQUIRED/);
 assert.equal(a.callback(v,proof,T).providerMutation,false);
 assert.throws(()=>a.callback(v,{...proof,bindingDigest:'0'.repeat(64)},T),/S2D_PROVIDER_PROOF_REQUIRED/);
 assert.throws(()=>a.callback(v,proof,1030),/S2D_PROVIDER_PROOF_REQUIRED/);
});

test('provider evidence required at reservation and a different run cannot complete the exchange',async()=>{
 const f=fixture(),hello=await f.run(f.packet('TEST_HELLO',1)),ack=f.packet('TEST_ACK',2,hello.receiptRef);
 f.providerAllowed(false);await assert.rejects(f.run(ack),/S2D_PROVIDER_PROOF_REQUIRED/);
 assert.equal(f.load().exchange.phase,'HELLO_RESERVED');f.providerAllowed(true);
 const a=await f.run(ack);assert.equal(f.load().exchange.providerRun.runId,'34');
 const end=f.packet('TEST_FINAL',3,a.receiptRef);f.providerRunId('99');
 await assert.rejects(f.run(end),/S2C_PROVIDER_RUN_CONFLICT/);assert.equal(f.load().exchange.phase,'ACK_RECORDED');
 f.providerRunId('34');await f.run(end);assert.equal(f.load().exchange.phase,'FINAL_RECORDED');
});
test('fresh signed status after old permit expiration returns immutable durable snapshot only',async()=>{
 const f=fixture(),hello=await f.run(f.packet('TEST_HELLO',1));f.now(1051);
 const status=f.packet('TEST_STATUS',2,hello.receiptRef,{issuedAt:1050,expiresAt:1090},{issuedAt:1050,expiresAt:1080});
 const r=await f.run(status);const view=await f.resolveStatus(status,r.receiptRef);
 assert.equal(view.snapshot.phase,'HELLO_RESERVED');assert.equal(view.providerMutation,false);
 await assert.rejects(f.resolveStatus(status,hello.receiptRef),/S2C_STATUS_BINDING/);
 f.statusAllowed(false);await assert.rejects(f.resolveStatus(status,r.receiptRef),/S2C_STATUS_READ_DENIED/);f.statusAllowed(true);
 const ack=await f.run(f.packet('TEST_ACK',3,hello.receiptRef,{issuedAt:1050,expiresAt:1090},{issuedAt:1050,expiresAt:1080}));
 await f.run(f.packet('TEST_FINAL',4,ack.receiptRef,{issuedAt:1050,expiresAt:1090},{issuedAt:1050,expiresAt:1080}));
 assert.equal((await f.resolveStatus(status,r.receiptRef)).snapshot.phase,'HELLO_RESERVED');
 assert.equal(f.load().exchange.phase,'FINAL_RECORDED');
});
