import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,createHash,sign} from 'node:crypto';
import {wire,MachineVerifier,signPacket,fingerprint,verifyAndReserve} from './node_verifier.mjs';
import {createGasSigner} from './gas_signer.mjs';
const gen=()=>generateKeyPairSync('rsa',{modulusLength:2048,publicExponent:65537});
const root=gen(),machine=gen(),authorizer=gen(),next=gen();
const pem=k=>k.publicKey.export({format:'pem',type:'spki'});
const identity=(k,keyId,keyVersion=1)=>({keyId,keyVersion,publicKey:pem(k),fingerprint:fingerprint(pem(k)),status:'ACTIVE',notBefore:1,notAfter:2000});
const now=1000;
const binding={scope:{serverId:'test-server',environment:'synthetic-i1'},targetRef:'test-target',releaseSha:'a'.repeat(40),profileRevision:1,policyRevision:2,
 executor:{executorId:'test-executor',projectRef:'test-project',repositoryId:'1234',workflowRef:'.github/workflows/test.yml',workflowSha:'b'.repeat(40),sourceSha:'c'.repeat(40),jobRef:'test-job',ref:'refs/heads/test/s2'}};
function fixture(){
 const p={testId:'test-1',stage:'TEST_HELLO',evidenceRef:null};
 const r={version:1,environment:'synthetic-i1',epoch:7,revisionRef:'rev-8',issuedAt:950,expiresAt:1100,state:'READY',pendingIntents:[],
 credentials:[{...identity(machine,'machine-1'),principal:'gas7-test',issuer:'gas7',audience:'receiver-test',purpose:'SYNTHETIC_I1',messageTypes:['TEST_HELLO','TEST_STATUS'],binding:structuredClone(binding)}],
 authorizers:[{...identity(authorizer,'approval-1'),purpose:'SYNTHETIC_I1'}]};
 const e={version:1,messageType:'TEST_HELLO',purpose:'SYNTHETIC_I1',issuer:'gas7',audience:'receiver-test',principal:'gas7-test',keyId:'machine-1',keyVersion:1,environment:'synthetic-i1',issuedAt:990,expiresAt:1050,messageId:'msg-1',payloadDigest:wire.digest(p),requestId:'request-1',operationId:'op-1',intentFingerprint:'d'.repeat(64),binding:structuredClone(binding),authorityEpoch:7,authorityRevisionRef:'rev-8',coordinatorEpoch:2,localFence:3,receiverFence:null};
 const verifier=new MachineVerifier({registryRootPem:pem(root),expectedAudience:'receiver-test',clock:()=>now});
 const pack=(options={})=>{
  const permit={version:1,decision:'ALLOW',permitId:'permit-1',approvalRef:'owner-approval-fixture',keyId:'approval-1',keyVersion:1,environment:'synthetic-i1',purpose:'SYNTHETIC_I1',audience:e.audience,envelopeDigest:wire.digest(e),authorityEpoch:r.epoch,authorityRevisionRef:r.revisionRef,registryDigest:wire.digest(r),issuedAt:991,expiresAt:1040,...options.permit};
  return {envelopePacket:signPacket('ENVELOPE',e,options.machineKey??machine.privateKey),payload:p,permitPacket:signPacket('PERMIT',permit,options.permitKey??authorizer.privateKey),
   registryPacket:signPacket('REGISTRY',r,options.rootKey??root.privateKey),checkpoint:{state:'READY',environment:r.environment,epoch:r.epoch,revisionRef:r.revisionRef,registryDigest:wire.digest(r),pendingIntents:[],observedAt:now,...options.checkpoint}};
 };
 return {p,r,e,verifier,pack};
}
test('CF1 canonical order, UTF8, integer grammar and strict decode',()=>{
 const x={z:[true,null,'Сульфи'],a:1};
 assert.equal(wire.canonical(x),'{"a":1,"z":[true,null,"Сульфи"]}');
 assert.equal(wire.digest(x),createHash('sha256').update('{"a":1,"z":[true,null,"Сульфи"]}').digest('hex'));
 assert.deepEqual(wire.decode(wire.canonical(x)),{a:1,z:[true,null,'Сульфи']});
 for(const raw of ['{"a":1,"a":1}','{"a":1.0}','{"a":1 }','{"z":1,"a":2}','{"__proto__":1}'])assert.throws(()=>wire.decode(raw));
 assert.throws(()=>wire.canonical({a:0.1}));
});
test('independent verified machine identity and action permit never imply execution',()=>{
 const f=fixture(),v=f.verifier.verify(f.pack());
 assert.equal(v.status,'VERIFIED_NOT_ADMITTED');assert.equal(v.principal,'gas7-test');assert.equal(v.expiresAt,1040);
});
test('machine key cannot issue action permit; registry root cannot impersonate machine',()=>{
 const f=fixture();
 assert.throws(()=>f.verifier.verify(f.pack({permitKey:machine.privateKey})),{code:'S2_SIGNATURE'});
 assert.throws(()=>f.verifier.verify(f.pack({machineKey:root.privateKey})),{code:'S2_SIGNATURE'});
 assert.throws(()=>f.verifier.verify(f.pack({rootKey:authorizer.privateKey})),{code:'S2_SIGNATURE'});
});
test('altered payload or signed envelope cannot pass',()=>{
 const f=fixture();let p=f.pack();p.payload={...p.payload,testId:'other'};
 assert.throws(()=>f.verifier.verify(p),{code:'S2_PAYLOAD_DIGEST'});
 p=f.pack();p.envelopePacket.value={...p.envelopePacket.value,requestId:'other'};
 assert.throws(()=>f.verifier.verify(p),{code:'S2_SIGNATURE'});
});
test('separate action permit binds exact envelope and registry',()=>{
 const f=fixture();
 for(const permit of [{envelopeDigest:'0'.repeat(64)},{registryDigest:'1'.repeat(64)},{audience:'wrong'},{authorityEpoch:9},{expiresAt:1060}])
  assert.throws(()=>f.verifier.verify(f.pack({permit})),{code:'S2_PERMIT_BINDING'});
});
test('wrong issuer audience purpose scope workflow ref or job rejected even if signed',()=>{
 for(const edit of [e=>e.issuer='other',e=>e.audience='other',e=>e.purpose='CI_DISPATCH',e=>e.binding.targetRef='other',e=>e.binding.executor.repositoryId='999',e=>e.binding.executor.workflowSha='e'.repeat(40),e=>e.binding.executor.ref='refs/heads/main',e=>e.binding.executor.jobRef='other',e=>e.environment='production',e=>e.receiverFence=1]){
  const f=fixture();edit(f.e);assert.throws(()=>f.verifier.verify(f.pack()));
 }
});
test('unverified or stale independent checkpoint fails closed',()=>{
 const f=fixture();for(const checkpoint of [{state:'UNKNOWN'},{epoch:6},{revisionRef:'old'},{registryDigest:'0'.repeat(64)},{pendingIntents:['pending']},{observedAt:969},{observedAt:1001}])
  assert.throws(()=>f.verifier.verify(f.pack({checkpoint})),{code:'S2_CURRENT_AUTHORITY'});
 assert.throws(()=>f.verifier.verify({...f.pack(),checkpoint:null}),{code:'S2_CURRENT_AUTHORITY'});
});
test('stale future expired and overlong messages or registry rejected',()=>{
 for(const edit of [f=>f.e.issuedAt=1001,f=>f.e.expiresAt=1000,f=>f.e.expiresAt=1200,f=>f.r.expiresAt=1000,f=>f.r.state='QUARANTINED',f=>f.r.pendingIntents=['intent']]){
  const f=fixture();edit(f);assert.throws(()=>f.verifier.verify(f.pack()));
 }
});
test('key revocation and overlapping rotation under current registry',()=>{
 const f=fixture(),old=structuredClone(f.pack());
 f.r.credentials.push({...f.r.credentials[0],...identity(next,'machine-2',2)});
 f.r.revisionRef='rev-9';f.e.authorityRevisionRef='rev-9';
 assert.equal(f.verifier.verify(f.pack()).status,'VERIFIED_NOT_ADMITTED');
 f.e.keyId='machine-2';f.e.keyVersion=2;
 assert.equal(f.verifier.verify(f.pack({machineKey:next.privateKey})).status,'VERIFIED_NOT_ADMITTED');
 f.r.credentials[0].status='REVOKED';f.r.revisionRef='rev-10';f.e.authorityRevisionRef='rev-10';
 assert.equal(f.verifier.verify(f.pack({machineKey:next.privateKey})).status,'VERIFIED_NOT_ADMITTED');
 f.e.keyId='machine-1';f.e.keyVersion=1;
 assert.throws(()=>f.verifier.verify(f.pack()),{code:'S2_MACHINE_SCOPE'});
 assert.throws(()=>f.verifier.verify({...old,checkpoint:f.pack().checkpoint}),{code:'S2_CURRENT_AUTHORITY'});
});
test('key reuse between principals and approval authorities denied',()=>{
 const f=fixture();f.r.authorizers[0]={...f.r.authorizers[0],publicKey:pem(machine),fingerprint:fingerprint(pem(machine))};
 assert.throws(()=>f.verifier.verify(f.pack()),{code:'S2_KEY_REUSE'});
});
test('callback messages need own scoped machine key and receiver fence',()=>{
 const f=fixture();f.e.messageType='TEST_ACK';f.e.receiverFence=1;f.p.stage='TEST_ACK';f.p.evidenceRef='receipt-1';f.e.payloadDigest=wire.digest(f.p);
 assert.throws(()=>f.verifier.verify(f.pack()),{code:'S2_MACHINE_SCOPE'});
 f.r.credentials[0].messageTypes=['TEST_ACK'];
 assert.equal(f.verifier.verify(f.pack()).status,'VERIFIED_NOT_ADMITTED');
 f.e.receiverFence=null;assert.throws(()=>f.verifier.verify(f.pack()),{code:'S2_FENCE'});
});
test('GAS Utilities signing emulation interoperates with Node RSA and UTF8',()=>{
 const f=fixture();
 const utilities={DigestAlgorithm:{SHA_256:'sha256'},Charset:{UTF_8:'UTF-8'},
  computeDigest:(alg,s)=>Array.from(createHash(alg).update(s,'utf8').digest(),b=>b>127?b-256:b),
  computeRsaSha256Signature:(s,k)=>Array.from(sign('RSA-SHA256',Buffer.from(s),k)),
  base64EncodeWebSafe:b=>Buffer.from(b).toString('base64url')};
 const gas=createGasSigner(utilities),p=f.pack();
 assert.equal(gas.wire.digest({z:'Сульфи',a:1}),wire.digest({a:1,z:'Сульфи'}));
 const signed=gas.signEnvelope(f.e,machine.privateKey);
 assert.deepEqual(signed,p.envelopePacket);
 assert.equal(f.verifier.verify({...p,envelopePacket:signed}).status,'VERIFIED_NOT_ADMITTED');
});
test('transaction port requires independent authority and rejects ambiguous reservation; controlled replay model only',async()=>{
 const f=fixture(),m=new Map(),permits=new Set();
 const raw=()=>{const {envelopePacket,payload,permitPacket}=f.pack();return wire.canonical({envelopePacket,payload,permitPacket});};
 // In-memory single-writer fixture. No distributed/durable evidence claimed.
 const port={transaction:async fn=>fn({currentAuthority:async()=>{const {registryPacket,checkpoint}=f.pack();return {registryPacket,checkpoint};},
  reserve:async b=>{const key=b.principal+':'+b.messageId,old=m.get(key);
   if(old)return old.envelopeDigest===b.envelopeDigest?{...old,status:'DUPLICATE'}:{status:'CONFLICT'};
   if(permits.has(b.permitId))return {status:'CONFLICT'};
   permits.add(b.permitId);const r={status:'RESERVED',envelopeDigest:b.envelopeDigest,receiptRef:'receipt-1'};m.set(key,r);return r;}})};
 const run=()=>verifyAndReserve({verifier:f.verifier,port,raw:raw()});
 assert.equal((await run()).status,'RESERVED_NOT_EXECUTED');assert.equal((await run()).status,'DUPLICATE_NOT_EXECUTED');
 f.e.requestId='changed';await assert.rejects(run(),{code:'S2_RESERVATION_UNKNOWN'});
 f.e.messageId='msg-2';await assert.rejects(run(),{code:'S2_RESERVATION_UNKNOWN'});
 await assert.rejects(verifyAndReserve({verifier:f.verifier,port:{transaction:fn=>fn({currentAuthority:async()=>null,reserve:async()=>{throw Error('must not reserve')}})},raw:raw()}),{code:'S2_CURRENT_AUTHORITY'});
 await assert.rejects(verifyAndReserve({verifier:f.verifier,port:null,raw:raw()}),{code:'S2_PORT_REQUIRED'});
});

test('revoked approval key and expired machine credential cannot authorize a fresh request',()=>{
 const f=fixture();f.r.authorizers[0].status='REVOKED';
 assert.throws(()=>f.verifier.verify(f.pack()),{code:'S2_PERMIT_KEY'});
 f.r.authorizers[0].status='ACTIVE';f.r.credentials[0].notAfter=1000;
 assert.throws(()=>f.verifier.verify(f.pack()),{code:'S2_MACHINE_SCOPE'});
});
test('signature domain separation prevents treating machine signature as approval signature',()=>{
 const f=fixture(),p=f.pack();
 p.permitPacket=signPacket('ENVELOPE',p.permitPacket.value,authorizer.privateKey);
 assert.throws(()=>f.verifier.verify(p),{code:'S2_SIGNATURE'});
});
test('unverified reservation cannot become a receipt or allow effect',async()=>{
 const f=fixture(),{envelopePacket,payload,permitPacket,registryPacket,checkpoint}=f.pack();
 const raw=wire.canonical({envelopePacket,payload,permitPacket});
 for(const result of [{status:'RESERVED',receiptRef:'r',envelopeDigest:'0'.repeat(64)},{status:'ALLOW'},{status:'DUPLICATE',receiptRef:null,envelopeDigest:wire.digest(f.e)}]){
  const port={transaction:fn=>fn({currentAuthority:async()=>({registryPacket,checkpoint}),reserve:async()=>result})};
  await assert.rejects(verifyAndReserve({verifier:f.verifier,port,raw}),{code:'S2_RESERVATION_UNKNOWN'});
 }
});

test('receiver obtains an immutable complete verified binding without unsigned substitutions',()=>{
 const f=fixture(),packet=f.pack(),b=f.verifier.verify(packet);
 assert.equal(b.issuer,f.e.issuer);assert.equal(b.audience,f.e.audience);
 assert.equal(b.purpose,'SYNTHETIC_I1');assert.equal(b.environment,'synthetic-i1');
 assert.equal(b.keyId,f.e.keyId);assert.equal(b.keyVersion,f.e.keyVersion);
 assert.equal(b.approvalRef,packet.permitPacket.value.approvalRef);
 assert.equal(b.approvalKeyVersion,packet.permitPacket.value.keyVersion);
 assert.equal(b.payloadDigest,f.e.payloadDigest);assert.equal(b.testId,f.p.testId);
 assert.equal(b.evidenceRef,null);assert.deepEqual(b.binding,f.e.binding);
 assert.ok(Object.isFrozen(b.binding.executor));assert.ok(Object.isFrozen(b.binding.scope));
 assert.throws(()=>{b.binding.executor.repositoryId='999'},TypeError);
 f.e.binding.executor.repositoryId='999';f.p.testId='changed';
 assert.equal(b.binding.executor.repositoryId,'1234');assert.equal(b.testId,'test-1');
 assert.equal(b.status,'VERIFIED_NOT_ADMITTED');
});
test('reservation ingress rejects oversized UTF8, malformed top-level JSON before touching store',async()=>{
 const f=fixture(),port={transaction:async()=>{throw Error('must not open transaction')}};
 const raw=wire.canonical(Array.from({length:40},()=> 'Ж'.repeat(2048)));
 assert.ok(raw.length<131072&&Buffer.byteLength(raw,'utf8')>131072);
 await assert.rejects(verifyAndReserve({verifier:f.verifier,port,raw}),{code:'S2_LENGTH'});
 for(const raw of ['null','[]','1','{}'])await assert.rejects(verifyAndReserve({verifier:f.verifier,port,raw}),{code:'S2_FIELDS'});
});
