// IAM-GUARD-01 B: dormant read-only wire candidate. No runtime, authority,
// signing custody, mutation, store, bootstrap or deployment in this module.
// Shared deterministic encoding for a future independently admitted GAS peer.
const fail=()=>{throw Error('IAM_GUARD_WIRE_INVALID');};
const exact=(v,ks)=>v&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===ks.length&&ks.every(k=>Object.hasOwn(v,k));
const id=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,256}$/.test(v);
const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const rev=v=>typeof v==='string'&&/^(0|[1-9][0-9]{0,18})$/.test(v)&&BigInt(v)<=9223372036854775807n;
const stamp=v=>Number.isSafeInteger(v)&&v>=0;
const ref=v=>typeof v==='string'&&v.length>0&&v.length<=256&&!/[\u0000-\u001f\u007f]/.test(v);
const nullable=(v,f)=>v===null||f(v);
export function guardTarget(v){
 if(!exact(v,['scriptId','deploymentId','scope','epoch'])||![v.scriptId,v.deploymentId,v.scope,v.epoch].every(id))fail();
 return {scriptId:v.scriptId,deploymentId:v.deploymentId,scope:v.scope,epoch:v.epoch};
}
export function guardReadRequest(v){
 if(!exact(v,['version','target','keyId','operation','nonce','issuedAt'])||v.version!==1||!id(v.keyId)||v.operation!=='READ_FLOOR'||!hash(v.nonce)||!stamp(v.issuedAt))fail();
 return {version:1,target:guardTarget(v.target),keyId:v.keyId,operation:'READ_FLOOR',nonce:v.nonce,issuedAt:v.issuedAt};
}
// This is an attested summary, not the persisted record/preimage. A signature
// over it is NOT enough for authorization or anti-rollback qualification.
export function guardFloorSummary(v){
 const keys=['sequence','stateDigest','previousDigest','securityRevision','securityDigest','denyDigest','phase','operationId','intentDigest','registerSequence','registerDigest','registerRevisionId','receiptRef','archiveRef'];
 if(!exact(v,keys)||![v.sequence,v.securityRevision,v.registerSequence].every(rev)||
  ![v.stateDigest,v.previousDigest,v.securityDigest,v.denyDigest,v.registerDigest].every(hash)||
  !['PENDING','READY'].includes(v.phase)||!nullable(v.operationId,id)||!nullable(v.intentDigest,hash)||
  (v.operationId===null)!==(v.intentDigest===null)||
  ![v.registerRevisionId,v.receiptRef,v.archiveRef].every(x=>nullable(x,ref))||
  (v.phase==='PENDING'&&v.operationId===null)||
  (v.phase==='READY'&&[v.registerRevisionId,v.receiptRef,v.archiveRef].some(x=>x===null)))fail();
 return Object.fromEntries(keys.map(k=>[k,v[k]]));
}
export function guardReadReply(v){
 if(!exact(v,['version','target','responseKeyId','operation','nonce','requestDigest','issuedAt','floor'])||v.version!==1||!id(v.responseKeyId)||
  v.operation!=='READ_FLOOR'||!hash(v.nonce)||!hash(v.requestDigest)||!stamp(v.issuedAt))fail();
 return {version:1,target:guardTarget(v.target),responseKeyId:v.responseKeyId,operation:'READ_FLOOR',nonce:v.nonce,requestDigest:v.requestDigest,issuedAt:v.issuedAt,floor:guardFloorSummary(v.floor)};
}
export const guardRequestMessage=v=>JSON.stringify(['ALCHEMIC-IAM-GUARD-REQUEST-1',guardReadRequest(v)]);
export const guardReplyMessage=v=>JSON.stringify(['ALCHEMIC-IAM-GUARD-REPLY-1',guardReadReply(v)]);
export function guardRequestEnvelope(v){
 if(!exact(v,['request','mac'])||typeof v.mac!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(v.mac))fail();
 return {request:guardReadRequest(v.request),mac:v.mac};
}
export function guardReplyEnvelope(v){
 if(!exact(v,['reply','signature'])||typeof v.signature!=='string'||!/^[A-Za-z0-9_-]{342,683}$/.test(v.signature))fail();
 return {reply:guardReadReply(v.reply),signature:v.signature};
}
