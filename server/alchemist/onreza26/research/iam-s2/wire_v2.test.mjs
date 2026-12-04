import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {MachineVerifier,sha256,verifyAndReserve} from './node_verifier.mjs';
import {verifyGasMessage,verifyGasTransition} from './gas7_projection.mjs';
import {createWire} from './wire.mjs';
const w=createWire(sha256,{version:2});
const fixture=JSON.parse(readFileSync(process.env.S2_VECTOR_FILE??new URL('./golden-v2.json',import.meta.url),'utf8'));
const clone=structuredClone;
let time=fixture.fixtureClock;
const verifier=new MachineVerifier({registryRootPem:fixture.registryRootPem,expectedAudience:'fixture-receiver',wireVersion:2,clock:()=>time});
const full=(name)=>({...clone(fixture.packets[name]),registryPacket:clone(fixture.registryPacket),checkpoint:clone(fixture.checkpoint)});
const project=(name,profile=fixture.profile)=>verifyGasMessage({verifier,profile,packet:full(name)});
const guard=(name,transition)=>verifyGasTransition({verifier,profile:fixture.profile,packet:full(name+'Transition'),transition});
test('all four exact signed public wire messages verify and retain profile, nonce, digest and scope',()=>{
 for(const name of ['hello','ack','final','status']){
  const p=project(name),m=fixture.packets[name].payload;
  assert.equal(p.verified.status,'VERIFIED_NOT_ADMITTED');
  assert.equal(p.verified.nonce,m.nonce);
  assert.equal(p.verified.payloadDigest,w.digest(m));
  assert.equal(p.proof.profileDigest,fixture.expected.profileDigest);
  if(name==='status')assert.deepEqual(p.query,{testId:m.testId,requestId:m.requestId,nonce:m.nonce});
  else assert.deepEqual(p.message,m);
 }
 assert.equal(project('status').verified.receiverFence,null);
 assert.equal(project('ack').message.payload.receipt.messageDigest,w.digest(fixture.packets.hello.payload));
 assert.equal(project('final').message.payload.ackDigest,fixture.expected.ackDigest);
});
test('signed wire v2 refuses downgrade, wrong profile, wrong purpose, altered nonce, ACK and message IDs',()=>{
 const old=new MachineVerifier({registryRootPem:fixture.registryRootPem,expectedAudience:'fixture-receiver',clock:()=>1000});
 assert.throws(()=>old.verify(full('hello')));
 for(const edit of [m=>m.nonce='a'.repeat(64),m=>m.profileDigest='a'.repeat(64),m=>m.messageId='other',m=>m.payload.kind='TEST_FINAL']){
  const p=full('hello');edit(p.payload);assert.throws(()=>verifier.verify(p));
 }
 const p=full('ack');p.payload.payload.receipt.providerMutation=true;assert.throws(()=>verifier.verify(p));
 const f=full('final');f.payload.payload.ackDigest='a'.repeat(64);assert.throws(()=>verifier.verify(f));
 assert.throws(()=>project('hello',{...fixture.profile,workflowId:'999'}),{code:'S2_PROFILE_BINDING'});
 assert.throws(()=>project('hello',{...fixture.profile,purpose:'PRODUCTION'}),{code:'S2_PROFILE'});
});
test('current deny, revoked key, old registry, pending intent and stale checkpoint remain fail closed in v2',()=>{
 const n=fixture.negative;
 assert.throws(()=>verifier.verify({...n.revokedPacket,registryPacket:n.revokedRegistry,checkpoint:n.revokedCheckpoint}),{code:'S2_MACHINE_SCOPE'});
 assert.throws(()=>verifier.verify({...full('hello'),checkpoint:n.revokedCheckpoint}),{code:'S2_CURRENT_AUTHORITY'});
 assert.throws(()=>verifier.verify({...full('hello'),checkpoint:{...fixture.checkpoint,pendingIntents:['pending']}}),{code:'S2_CURRENT_AUTHORITY'});
 assert.throws(()=>verifier.verify({...full('hello'),checkpoint:{...fixture.checkpoint,observedAt:969}}),{code:'S2_CURRENT_AUTHORITY'});
});
test('exact transition guard is a separate signed permit and cannot be used as message permission',()=>{
 const t=fixture.transitions.hello,g=guard('hello',t);
 assert.equal(g.transitionDigest,w.digest(t));assert.equal(g.authorityEpoch,7);
 assert.throws(()=>guard('hello',{...t,nextDigest:'f'.repeat(64)}),{code:'S2_TRANSITION_BINDING'});
 assert.throws(()=>project('helloTransition'),{code:'S2_TRANSITION_BINDING'});
 assert.throws(()=>verifyGasTransition({verifier,profile:fixture.profile,packet:full('deniedStatusTransition'),transition:t}),{code:'S2_TRANSITION_BINDING'});
 assert.throws(()=>verifyGasTransition({verifier,profile:fixture.profile,packet:full('hello'),transition:t}),{code:'S2_TRANSITION_BINDING'});
});
test('v2 exact replay uses durable receipt port, never a second effect; fixture store only',async()=>{
 const p=full('hello'),raw=w.canonical({envelopePacket:p.envelopePacket,permitPacket:p.permitPacket,payload:p.payload});
 const stored=new Map();let writes=0;
 const port={transaction:async fn=>fn({currentAuthority:async()=>({registryPacket:p.registryPacket,checkpoint:p.checkpoint}),reserve:async b=>{
  const k=b.principal+':'+b.messageId,old=stored.get(k);
  if(old)return old.envelopeDigest===b.envelopeDigest?{...old,status:'DUPLICATE'}:{status:'CONFLICT'};
  writes++;const r={status:'RESERVED',envelopeDigest:b.envelopeDigest,receiptRef:'fixture-receipt'};stored.set(k,r);return r;
 }})};
 assert.equal((await verifyAndReserve({verifier,port,raw})).status,'RESERVED_NOT_EXECUTED');
 assert.equal((await verifyAndReserve({verifier,port,raw})).status,'DUPLICATE_NOT_EXECUTED');
 assert.equal(writes,1);
});
test('actual pinned GAS7 §30 reducer and admission adapter consume IAM signed projections',async()=>{
 assert.ok(process.env.GAS7_SOURCE_DIR,'pinned GAS7 source required');
 const load=f=>import(pathToFileURL(resolve(process.env.GAS7_SOURCE_DIR,f)).href);
 const {createCf1Contract}=await load('cf1-contract.mjs');
 const {createS2GithubAdapter}=await load('s2-github-adapter.mjs');
 const {createS2SyntheticExchange}=await load('s2-synthetic-exchange.mjs');
 const {createS2AdmissionStore}=await load('s2-admission-store.mjs');
 const c=createCf1Contract(sha256),adapter=createS2GithubAdapter(c),p=fixture.profile;
 assert.equal(c.digest(p),fixture.expected.profileDigest);
 for(const name of ['hello','ack','final','status'])assert.equal(c.digest(fixture.packets[name].payload),w.digest(fixture.packets[name].payload));
 const evidence={verifyMessage:m=>{
  const name=m.type==='TEST_HELLO'?'hello':'final',v=project(name);
  assert.deepEqual(v.message,m);return v.proof;
 },verifyLookup:q=>{const x=project('status');assert.deepEqual(q,x.query);return x.proof;},
 // Explicit synthetic closure fixture ONLY: signatures do not prove closure.
 verifySyntheticClosure:(m,ack)=>({messageDigest:c.digest(m),ackDigest:c.digest(ack),noFurtherEffect:true,noEffectOccurred:true,receiverFenceClosed:true,proofRef:'fixture-closure'})};
 const exchange=createS2SyntheticExchange({contract:c,adapter,profile:p,ports:{evidence}});
 let state=exchange.empty(),commits=0;
 const anchor=()=>({namespace:'fixture-namespace',revision:state.revision,stateDigest:c.digest(state),anchorRef:'anchor-'+state.revision});
 const backend={readVerifiedCurrent:namespace=>({kind:'CURRENT',namespace,proofRef:'fixture-anchor',state:clone(state),anchor:anchor()}),
 commitGuarded:r=>{
  const t={namespace:r.namespace,expectedAnchor:r.expectedAnchor,nextRevision:r.nextRevision,nextDigest:r.nextDigest};
  assert.deepEqual(t.expectedAnchor,anchor());assert.equal(c.digest(r.nextState),t.nextDigest);
  // Controlled independent verification at commit boundary, not a distributed store.
  assert.deepEqual(r.guard,guard(state.revision===0?'hello':'final',t));
  state=clone(r.nextState);commits++;
  return {kind:'COMMITTED',requestDigest:r.requestDigest,commitProofRef:'fixture-commit',anchor:anchor()};
 }};
 const store=createS2AdmissionStore({contract:c,validate:exchange.validate,backend,namespace:'fixture-namespace',clock:()=>time,guardForTransition:t=>guard(state.revision===0?'hello':'final',t)});
 time=1000;
 const h=fixture.packets.hello.payload;
 const ack=exchange.apply(store,h,time);
 assert.deepEqual(ack.receipt,fixture.packets.ack.payload.payload.receipt);
 assert.deepEqual(state,fixture.expected.after);
 assert.equal(exchange.apply(store,h,time).duplicate,true);assert.equal(commits,1);
 const q=project('status').query;assert.equal(exchange.lookup(store,q,time).kind,'FOUND');
 time=1001;
 const f=fixture.packets.final.payload;
 const fin=exchange.apply(store,f,time);assert.equal(fin.receipt.kind,'TEST_FINAL');
 assert.deepEqual(state,fixture.expected.completed);assert.equal(commits,2);
 assert.equal(exchange.apply(store,f,time).duplicate,true);
 time=1000;
});
