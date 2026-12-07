import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createCf1Contract} from './cf1-contract.mjs';
import {createS2AdmissionStore} from './s2-admission-store.mjs';
import {createS2GithubAdapter} from './s2-github-adapter.mjs';
import {createS2SyntheticExchange} from './s2-synthetic-exchange.mjs';
const c=createCf1Contract(s=>createHash('sha256').update(s).digest('hex')),T=100000;
const adapter=createS2GithubAdapter(c);
const p={version:1,purpose:'SYNTHETIC_ROUNDTRIP',environment:'synthetic-test',testId:'test1',repositoryId:'123',installationId:'456',workflowId:'789',workflowRef:'owner/repo/.github/workflows/test.yml@refs/heads/test',workflowSha:'a'.repeat(40),sourceSha:'b'.repeat(40),gitRef:'refs/heads/test',jobRef:'job',gasTestRef:'test-endpoint',machineProfileRef:'machine',expiresAt:T+60000};
function fixture(){
 let allow=true,close=true,lose=false,missing=false,now=T,badGuard=false;
 const profileDigest=c.digest(p),ns='synthetic-receiver';
 const ports={evidence:{
   verifyMessage:m=>allow?{messageDigest:c.digest(m),profileDigest,purpose:'SYNTHETIC_ROUNDTRIP',messageType:m.type,proofRef:'machine-proof',expiresAt:T+60000}:null,
   verifySyntheticClosure:(m,ack)=>close?{messageDigest:c.digest(m),ackDigest:c.digest(ack),noFurtherEffect:true,noEffectOccurred:true,receiverFenceClosed:true,proofRef:'closure'}:null,
   verifyLookup:q=>allow?{queryDigest:c.digest(q),profileDigest,purpose:'SYNTHETIC_READ',proofRef:'lookup',expiresAt:T+60000}:null}};
 const make=()=>createS2SyntheticExchange({contract:c,adapter,profile:p,ports});
 let persisted=JSON.stringify(make().empty());
 const load=()=>JSON.parse(persisted),anchor=()=>({namespace:ns,revision:load().revision,stateDigest:c.digest(load()),anchorRef:'anchor-'+load().revision});
 const backend={readVerifiedCurrent:()=>missing?null:{kind:'CURRENT',namespace:ns,state:load(),anchor:anchor(),proofRef:'current'},commitGuarded:r=>{
   const {namespace,expectedAnchor,nextRevision,nextDigest}=r;
   if(c.digest(expectedAnchor)!==c.digest(anchor()))return {kind:'CONFLICT'};
   if(!allow||r.guard.transitionDigest!==c.digest({namespace,expectedAnchor,nextRevision,nextDigest})||nextDigest!==c.digest(r.nextState))return {kind:'DENIED'};
   persisted=JSON.stringify(r.nextState);if(lose)throw Error('lost ACK');
   return {kind:'COMMITTED',anchor:anchor(),requestDigest:r.requestDigest,commitProofRef:'commit'};
 }};
 const store=()=>createS2AdmissionStore({contract:c,validate:make().validate,backend,namespace:ns,guardForTransition:v=>({proofRef:'auth',authorityRevisionRef:'rev',authorityEpoch:1,actionDigest:c.digest({testId:p.testId}),transitionDigest:badGuard?'0'.repeat(64):c.digest(v),expiresAt:T+60000}),clock:()=>now});
 const hello={version:1,type:'TEST_HELLO',profileDigest,testId:p.testId,requestId:'req1',nonce:'nonce1',messageId:'hello1',payload:{kind:'TEST_HELLO'}};
 const final=ack=>({...hello,type:'TEST_FINAL',messageId:'final1',payload:{kind:'TEST_FINAL',ackDigest:c.digest(ack)}});
 const query={testId:p.testId,requestId:'req1',nonce:'nonce1'};
 return {make,store,hello,final,query,allow:x=>allow=x,close:x=>close=x,lose:x=>lose=x,missing:x=>missing=x,badGuard:x=>badGuard=x,advance:x=>now=x};
}
test('S2 synthetic HELLO -> durable ACK -> FINAL across reconstruction; lost response lookup',()=>{
 const f=fixture();f.lose(true);
 assert.throws(()=>f.make().apply(f.store(),f.hello,T),/lost ACK/);
 f.lose(false);const found=f.make().lookup(f.store(),f.query,T);
 assert.equal(found.kind,'FOUND');assert.equal(found.ack.kind,'TEST_ACK');assert.equal(found.final,null);
 assert.equal(f.make().apply(f.store(),f.hello,T).duplicate,true);
 assert.equal(f.store().read().revision,1);
 f.advance(T+1);f.lose(true);
 assert.throws(()=>f.make().apply(f.store(),f.final(found.ack),T+1),/lost ACK/);
 f.lose(false);const complete=f.make().lookup(f.store(),f.query,T+1);
 assert.equal(complete.final.kind,'TEST_FINAL');assert.equal(complete.final.providerMutation,false);
 assert.equal(f.make().apply(f.store(),f.final(found.ack),T+1).duplicate,true);assert.equal(f.store().read().revision,2);
});
test('S2 synthetic protocol rejects out of order, mismatched request, replay mutation and unsafe closure',()=>{
 const f=fixture(),a=f.make(),s=f.store();
 assert.throws(()=>a.apply(s,f.final({x:1}),T),/S2_TEST_ACK_REQUIRED/);
 assert.throws(()=>a.apply(s,{...f.hello,payload:{kind:'TEST_HELLO',operation:'recovery.redeploy'}},T),/S2_TEST_PAYLOAD/);
 f.badGuard(true);assert.throws(()=>a.apply(s,f.hello,T),/S2_GUARD_REQUIRED/);f.badGuard(false);
 const ack=a.apply(s,f.hello,T).receipt;
 assert.throws(()=>a.apply(s,{...f.hello,requestId:'req2'},T),/S2_TEST_REQUEST_CONFLICT/);
 assert.throws(()=>a.apply(s,{...f.final(ack),messageId:'hello1'},T),/S2_TEST_MESSAGE_CONFLICT/);
 assert.throws(()=>a.apply(s,{...f.hello,messageId:'hello2'},T),/S2_TEST_ALREADY_RESERVED/);
 f.close(false);assert.throws(()=>a.apply(s,f.final(ack),T),/S2_TEST_CLOSURE_REQUIRED/);
 f.allow(false);assert.throws(()=>a.lookup(s,f.query,T),/S2_TEST_LOOKUP_PROOF_REQUIRED/);
 f.allow(true);f.missing(true);assert.throws(()=>a.lookup(s,f.query,T),/S2_STATE_UNKNOWN/);
});
