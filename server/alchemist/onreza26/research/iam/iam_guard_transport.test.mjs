import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,createHmac,createSecretKey,generateKeyPairSync,sign} from 'node:crypto';
import {createIamGuardReadTransport} from './iam_guard_transport.mjs';
import {guardRequestMessage,guardReplyMessage,guardReplyEnvelope,guardFloorSummary} from './iam_guard_wire.mjs';
const target={scriptId:'synthetic_script',deploymentId:'synthetic_deploy',scope:'synthetic',epoch:'e1'};
const hex=c=>c.repeat(64),at=100000;
const floor={sequence:'2',stateDigest:hex('a'),previousDigest:hex('b'),securityRevision:'1',securityDigest:hex('c'),denyDigest:hex('d'),phase:'READY',operationId:'op1',intentDigest:hex('e'),registerSequence:'2',registerDigest:hex('f'),registerRevisionId:'doc_rev',receiptRef:'receipt1',archiveRef:'archive1'};
const requestKey=createSecretKey(Buffer.alloc(32,7));
const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048}); // synthetic only
const config={enabled:true,target,keyId:'read1',requestKey,responseKeyId:'reply1',responsePublicKey:publicKey,clock:()=>at};
function fixture(raw,modify=r=>r){
 const {request,mac}=JSON.parse(raw),msg=guardRequestMessage(request);
 assert.equal(mac,createHmac('sha256',requestKey).update(msg,'utf8').digest('base64url'));
 const r=modify({version:1,target,operation:'READ_FLOOR',responseKeyId:'reply1',nonce:request.nonce,requestDigest:createHash('sha256').update(msg,'utf8').digest('hex'),issuedAt:at,floor});
 const signature=sign('RSA-SHA256',Buffer.from(guardReplyMessage(r),'utf8'),privateKey).toString('base64url');
 return JSON.stringify(guardReplyEnvelope({reply:r,signature}));
}
test('default off never requests and returns no authority',async()=>{
 await assert.rejects(createIamGuardReadTransport({request:()=>assert.fail()}).readFloor(),/IAM_GUARD_DISABLED/);
 const t=createIamGuardReadTransport({...config,request:async(u,o)=>new Response(fixture(o.body))});
 assert.equal((await t.readFloor()).status,'SIGNED_SUMMARY_NOT_AUTHORIZED');
});
test('one ContentService redirect only, without credentials or body',async()=>{
 let raw,n=0;
 const t=createIamGuardReadTransport({...config,request:async(u,o)=>{
  n++;if(n===1){raw=o.body;return new Response(null,{status:302,headers:{location:'https://script.googleusercontent.com/macros/echo?synthetic=1'}});}
  assert.equal(o.method,'GET');assert.equal(o.body,undefined);assert.equal(o.headers.Authorization,undefined);assert.equal(o.redirect,'manual');
  return new Response(fixture(raw));
 }});
 assert.equal((await t.readFloor()).floor.sequence,'2');assert.equal(n,2);
});
test('deny replay, wrong target, stale response, invalid signature and arbitrary redirect',async()=>{
 let replay;
 const valid=createIamGuardReadTransport({...config,request:async(u,o)=>{replay=fixture(o.body);return new Response(replay);}});
 await valid.readFloor();
 const cases=[
  async()=>new Response(replay),
  async(u,o)=>new Response(fixture(o.body,r=>({...r,target:{...target,epoch:'e2'}}))),
  async(u,o)=>new Response(fixture(o.body,r=>({...r,issuedAt:0}))),
  async(u,o)=>{const a=JSON.parse(fixture(o.body));a.signature='A'.repeat(342);return new Response(JSON.stringify(a));},
  async()=>new Response(null,{status:302,headers:{location:'https://example.invalid/macros/echo'}}),
  async()=>new Response('x'.repeat(16385))
 ];
 for(const request of cases)await assert.rejects(createIamGuardReadTransport({...config,request}).readFloor(),/IAM_GUARD_READ_HOLD/);
});
test('floor summary strict shape, noncanonical revision and incomplete evidence rejected',()=>{
 assert.throws(()=>guardFloorSummary({...floor,extra:true}));
 assert.throws(()=>guardFloorSummary({...floor,sequence:'02'}));
 assert.throws(()=>guardFloorSummary({...floor,receiptRef:null}));
 assert.throws(()=>guardFloorSummary({...floor,phase:'PENDING',operationId:null,intentDigest:null}));
});
