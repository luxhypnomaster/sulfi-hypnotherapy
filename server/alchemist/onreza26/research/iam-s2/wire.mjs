// S2-A/B controlled wire v1. No IO, no runtime admission.
// Canonicalization matches GAS7 CF1 sorted-key JSON / safe integers.
// All time values here are integer Unix seconds, never CF1 event milliseconds.
const fail=(code='S2_INVALID')=>{throw Object.assign(Error(code),{code});};
const check=(v,code)=>{if(!v)fail(code);};
const id=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(v);
const pos=v=>Number.isSafeInteger(v)&&v>0;
const nat=v=>Number.isSafeInteger(v)&&v>=0;
const hex=(v,n)=>typeof v==='string'&&v.length===n&&/^[0-9a-f]+$/.test(v);
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&[Object.prototype,null].includes(Object.getPrototypeOf(v));
const exact=(v,keys)=>check(object(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k)),'S2_FIELDS');
const distinct=(a,max,validator)=>Array.isArray(a)&&a.length>0&&a.length<=max&&a.every(validator)&&new Set(a).size===a.length;
const b64=v=>typeof v==='string'&&v.length>=342&&v.length<=684&&/^[A-Za-z0-9_-]+$/.test(v);
export const purposes=Object.freeze(['SYNTHETIC_I1','DIAGNOSTIC_READ','CI_DISPATCH','SCHEDULER','CALLBACK']);
export const testMessages=Object.freeze(['TEST_HELLO','TEST_ACK','TEST_FINAL','TEST_STATUS']);
export const maxProofSec=120;
export const maxRegistrySec=300;
export function canonical(v,depth=0){
 check(depth<=12,'S2_DEPTH');
 if(v===null||typeof v==='boolean'||typeof v==='string'){
  if(typeof v==='string')check(v.length<=4096,'S2_LENGTH');
  return JSON.stringify(v);
 }
 if(typeof v==='number'){check(Number.isSafeInteger(v),'S2_NUMBER');return JSON.stringify(v);}
 if(Array.isArray(v)){check(v.length<=256,'S2_LENGTH');return '['+v.map(x=>canonical(x,depth+1)).join(',')+']';}
 check(object(v)&&Object.keys(v).length<=64,'S2_OBJECT');
 return '{'+Object.keys(v).sort().map(k=>{
  check(id(k)&&!['__proto__','constructor','prototype'].includes(k),'S2_KEY');
  return JSON.stringify(k)+':'+canonical(v[k],depth+1);
 }).join(',')+'}';
}
export function createWire(sha256,{version=1}={}){
 check([1,2].includes(version),'S2_VERSION');
 function digest(v){const s=canonical(v);check(s.length<=131072,'S2_LENGTH');const h=sha256(s);check(hex(h,64),'S2_HASH');return h;}
 // Accept canonical wire only: no duplicate keys, alternate numeric encodings,
 // trailing content or parser disagreements. Adapter must bound UTF-8 bytes.
 function decode(raw){
  check(typeof raw==='string'&&raw.length<=131072,'S2_LENGTH');
  let v;try{v=JSON.parse(raw);}catch{fail('S2_JSON');}
  check(canonical(v)===raw,'S2_NONCANONICAL');return v;
 }
 function signed(kind,value){return canonical(['ALCHEMIC-S2',version,kind,value]);}
 function lifetime(x,now,max){
  check(nat(now)&&nat(x.issuedAt)&&pos(x.expiresAt)&&x.issuedAt<=now&&now<x.expiresAt&&x.expiresAt>x.issuedAt&&x.expiresAt-x.issuedAt<=max,'S2_FRESHNESS');
 }
 function execution(x){
  exact(x,['executorId','projectRef','repositoryId','workflowRef','workflowSha','sourceSha','jobRef','ref']);
  check([x.executorId,x.projectRef,x.jobRef].every(id)&&typeof x.repositoryId==='string'&&/^[1-9][0-9]{0,19}$/.test(x.repositoryId),'S2_EXECUTOR');
  check(typeof x.workflowRef==='string'&&/^\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml$/.test(x.workflowRef)&&typeof x.ref==='string'&&/^refs\/heads\/[A-Za-z0-9][A-Za-z0-9_.\/-]{0,190}$/.test(x.ref)&&!x.ref.includes('..')&&!x.ref.includes('//')&&hex(x.workflowSha,40)&&hex(x.sourceSha,40),'S2_PIN');
 }
 function binding(x){
  exact(x,['scope','targetRef','releaseSha','profileRevision','policyRevision','executor',...(version===2?['profileDigest']:[])]);
  if(version===2)check(hex(x.profileDigest,64),'S2_PROFILE_DIGEST');
  exact(x.scope,['serverId','environment']);
  check([x.scope.serverId,x.scope.environment,x.targetRef].every(id)&&hex(x.releaseSha,40)&&pos(x.profileRevision)&&pos(x.policyRevision),'S2_BINDING');
  execution(x.executor);
 }
 function envelope(x,now){
  exact(x,['version','messageType','purpose','issuer','audience','principal','keyId','keyVersion','environment','issuedAt','expiresAt','messageId','payloadDigest','requestId','operationId','intentFingerprint','binding','authorityEpoch','authorityRevisionRef','coordinatorEpoch','localFence','receiverFence']);
  check(x.version===version&&testMessages.includes(x.messageType)&&x.purpose==='SYNTHETIC_I1','S2_PURPOSE_DISABLED');
  check([x.issuer,x.audience,x.principal,x.keyId,x.environment,x.messageId,x.requestId,x.operationId,x.authorityRevisionRef].every(id)&&pos(x.keyVersion)&&pos(x.authorityEpoch)&&pos(x.coordinatorEpoch)&&pos(x.localFence)&&hex(x.payloadDigest,64)&&hex(x.intentFingerprint,64),'S2_ENVELOPE');
  binding(x.binding);
  check(x.binding.scope.environment===x.environment&&x.environment==='synthetic-i1','S2_ISOLATION');
  // Read-only STATUS must work even when initial ACK/fence was lost.
  check(x.messageType==='TEST_HELLO'?x.receiverFence===null:version===2&&x.messageType==='TEST_STATUS'?x.receiverFence===null||pos(x.receiverFence):pos(x.receiverFence),'S2_FENCE');
  lifetime(x,now,maxProofSec);return x;
 }
 function registry(x,now){
  exact(x,['version','environment','epoch','revisionRef','issuedAt','expiresAt','state','pendingIntents','credentials','authorizers']);
  check(x.version===version&&x.environment==='synthetic-i1'&&pos(x.epoch)&&id(x.revisionRef)&&x.state==='READY'&&Array.isArray(x.pendingIntents)&&x.pendingIntents.length===0,'S2_AUTHORITY_CLOSED');
  lifetime(x,now,maxRegistrySec);
  check(Array.isArray(x.credentials)&&x.credentials.length>0&&x.credentials.length<=64&&Array.isArray(x.authorizers)&&x.authorizers.length>0&&x.authorizers.length<=16,'S2_REGISTRY');
  const keys=new Set(),fingerprints=new Set();
  for(const c of x.credentials){
   exact(c,['principal','issuer','audience','keyId','keyVersion','publicKey','fingerprint','status','notBefore','notAfter','purpose','messageTypes','binding']);
   check([c.principal,c.issuer,c.audience,c.keyId].every(id)&&pos(c.keyVersion)&&typeof c.publicKey==='string'&&c.publicKey.length<=4096&&hex(c.fingerprint,64)&&['ACTIVE','REVOKED'].includes(c.status)&&nat(c.notBefore)&&pos(c.notAfter)&&c.notAfter>c.notBefore&&purposes.includes(c.purpose)&&distinct(c.messageTypes,4,m=>testMessages.includes(m)),'S2_CREDENTIAL');
   binding(c.binding);
   check(c.binding.scope.environment===x.environment,'S2_ISOLATION');
   const k=c.principal+':'+c.keyId+':'+c.keyVersion;
   check(!keys.has(k)&&!fingerprints.has(c.fingerprint),'S2_KEY_REUSE');keys.add(k);fingerprints.add(c.fingerprint);
  }
  for(const a of x.authorizers){
   exact(a,['keyId','keyVersion','publicKey','fingerprint','status','notBefore','notAfter','purpose']);
   check(id(a.keyId)&&pos(a.keyVersion)&&typeof a.publicKey==='string'&&a.publicKey.length<=4096&&hex(a.fingerprint,64)&&['ACTIVE','REVOKED'].includes(a.status)&&nat(a.notBefore)&&pos(a.notAfter)&&a.notAfter>a.notBefore&&a.purpose==='SYNTHETIC_I1','S2_AUTHORIZER');
   const k='approval:'+a.keyId+':'+a.keyVersion;
   check(!keys.has(k)&&!fingerprints.has(a.fingerprint),'S2_KEY_REUSE');keys.add(k);fingerprints.add(a.fingerprint);
  }
  return x;
 }
 function permit(x,now){
  exact(x,['version','decision','permitId','approvalRef','keyId','keyVersion','environment','purpose','audience','envelopeDigest','authorityEpoch','authorityRevisionRef','registryDigest','issuedAt','expiresAt',...(version===2?['action','transitionDigest']:[])]);
  if(version===2)check(x.action==='MESSAGE'?x.transitionDigest===null:x.action==='TRANSITION'&&hex(x.transitionDigest,64),'S2_PERMIT_ACTION');
  check(x.version===version&&x.decision==='ALLOW'&&x.environment==='synthetic-i1'&&x.purpose==='SYNTHETIC_I1'&&[x.permitId,x.approvalRef,x.keyId,x.audience,x.authorityRevisionRef].every(id)&&pos(x.keyVersion)&&pos(x.authorityEpoch)&&hex(x.registryDigest,64)&&hex(x.envelopeDigest,64),'S2_PERMIT');
  lifetime(x,now,maxProofSec);return x;
 }
 function packet(p){exact(p,['value','signature']);check(b64(p.signature),'S2_SIGNATURE_FORMAT');return p;}
 // Validate only the exact synthetic message shape; no generic command/payload.
 function payload(x,messageType){
  if(version===2){
   exact(x,['version','type','profileDigest','testId','requestId','nonce','messageId','payload']);
   check(x.version===1&&x.type===messageType&&hex(x.profileDigest,64)&&[x.testId,x.requestId,x.messageId].every(id)&&hex(x.nonce,64),'S2_TEST_PAYLOAD');
   if(messageType==='TEST_HELLO'||messageType==='TEST_STATUS'){
    exact(x.payload,['kind']);check(x.payload.kind===messageType,'S2_TEST_PAYLOAD');
   }else if(messageType==='TEST_FINAL'){
    exact(x.payload,['kind','ackDigest']);check(x.payload.kind===messageType&&hex(x.payload.ackDigest,64),'S2_TEST_PAYLOAD');
   }else if(messageType==='TEST_ACK'){
    exact(x.payload,['kind','receipt']);check(x.payload.kind===messageType,'S2_TEST_PAYLOAD');
    const r=x.payload.receipt;
    exact(r,['kind','testId','requestId','nonce','messageId','messageDigest','recordedAt','revision','providerMutation']);
    check(r.kind==='TEST_ACK'&&r.testId===x.testId&&r.requestId===x.requestId&&r.nonce===x.nonce&&id(r.messageId)&&r.messageId!==x.messageId&&hex(r.messageDigest,64)&&nat(r.recordedAt)&&r.revision===1&&r.providerMutation===false,'S2_ACK_BINDING');
   }else fail('S2_TEST_PAYLOAD');
   return x;
  }
  exact(x,['testId','stage','evidenceRef']);
  check(id(x.testId)&&x.stage===messageType&&(messageType==='TEST_HELLO'?x.evidenceRef===null:id(x.evidenceRef)),'S2_TEST_PAYLOAD');
  return x;
 }
 return {version,canonical,digest,decode,signed,envelope,registry,permit,packet,payload};
}
