// S2-AUTHORITY-EVIDENCE v1, controlled verification only.
// No database, network, authority writer, execution permission or fallback.
import {createPublicKey,verify} from 'node:crypto';
import {wire,fingerprint} from './node_verifier.mjs';
const fail=code=>{throw Object.assign(Error(code),{code});};
const check=(v,c)=>{if(!v)fail(c);};
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(x);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const nat=x=>Number.isSafeInteger(x)&&x>=0;
const pos=x=>nat(x)&&x>0;
const exact=(x,ks)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===ks.length&&ks.every(k=>Object.hasOwn(x,k));
const digest=x=>wire.digest(x);
export const signingInput=(kind,value)=>wire.canonical(['ALCHEMIC-S2-AUTHORITY-EVIDENCE',1,kind,value]);
export function authenticated(packet,kind,pem){
 check(exact(packet,['value','signature'])&&typeof packet.signature==='string'&&/^[A-Za-z0-9_-]{342,684}$/.test(packet.signature),'S2AE_PACKET');
 const key=createPublicKey(pem);fingerprint(pem);
 const sig=Buffer.from(packet.signature,'base64url');
 check(sig.toString('base64url')===packet.signature&&sig.length===key.asymmetricKeyDetails.modulusLength/8&&verify('RSA-SHA256',Buffer.from(signingInput(kind,packet.value)),key,sig),'S2AE_SIGNATURE');
 return packet.value;
}
export function fresh(v,now){
 check(nat(now)&&nat(v.issuedAt)&&pos(v.expiresAt)&&v.issuedAt<=now&&now<v.expiresAt&&v.expiresAt-v.issuedAt<=30,'S2AE_FRESHNESS');
}
function head(h){
 check(exact(h,['namespace','sequence','epoch','revisionRef','registryDigest','retirementDigest','pendingDigest','state'])&&id(h.namespace)&&pos(h.sequence)&&pos(h.epoch)&&id(h.revisionRef)&&[h.registryDigest,h.retirementDigest,h.pendingDigest].every(hex)&&['READY','QUARANTINED'].includes(h.state),'S2AE_HEAD');
 return h;
}
const emptyPending=digest([]);
function registryInfo(r){
 check(r&&[1,2].includes(r.version)&&r.environment==='synthetic-i1'&&pos(r.epoch)&&id(r.revisionRef)&&Array.isArray(r.credentials)&&Array.isArray(r.authorizers)&&r.credentials.length<=64&&r.authorizers.length<=16&&Array.isArray(r.pendingIntents),'S2AE_REGISTRY');
 const out=new Map();
 for(const [role,items] of [['machine',r.credentials],['authorizer',r.authorizers]])for(const k of items){
  check(hex(k.fingerprint)&&fingerprint(k.publicKey)===k.fingerprint&&['ACTIVE','REVOKED'].includes(k.status)&&pos(k.keyVersion)&&id(k.keyId)&&(role==='authorizer'||id(k.principal))&&!out.has(k.fingerprint),'S2AE_KEY');
  out.set(k.fingerprint,{role,principal:role==='machine'?k.principal:null,keyId:k.keyId,keyVersion:k.keyVersion,status:k.status});
 }
 return out;
}
function retirements(list){
 check(Array.isArray(list)&&list.length<=256&&list.every(hex)&&new Set(list).size===list.length&&wire.canonical([...list].sort())===wire.canonical(list),'S2AE_RETIREMENTS');return list;
}
function bindRegistry(h,r,retired){
 const keys=registryInfo(r);retirements(retired);
 check(h.epoch===r.epoch&&h.revisionRef===r.revisionRef&&h.registryDigest===digest(r)&&h.retirementDigest===digest(retired)&&h.pendingDigest===digest(r.pendingIntents)&&h.state===r.state,'S2AE_REGISTRY_BINDING');
 for(const [f,k] of keys)check(k.status==='REVOKED'?retired.includes(f):!retired.includes(f),'S2AE_KEY_RETIRED');
 return keys;
}
// Independently authenticated, challenge-bound latest observation.
// 'floor' must be read from independently protected durable state, NEVER backup.
export function verifyCurrent({packet,observerPem,expected,registry,retired,floor,now}){
 check(expected&&id(expected.namespace)&&hex(expected.challenge)&&id(expected.audience),'S2AE_EXPECTED');
 const v=authenticated(packet,'CURRENT',observerPem);
 check(exact(v,['version','kind','audience','challenge','head','issuedAt','expiresAt'])&&v.version===1&&v.kind==='CURRENT'&&v.audience===expected.audience&&v.challenge===expected.challenge,'S2AE_CURRENT_BINDING');
 fresh(v,now);const h=head(v.head),f=head(floor);
 check(h.namespace===expected.namespace&&f.namespace===h.namespace&&h.sequence>=f.sequence&&h.epoch>=f.epoch&&(h.sequence!==f.sequence||digest(h)===digest(f)),'S2AE_ROLLBACK');
 bindRegistry(h,registry,retired);
 check(h.state==='READY'&&h.pendingDigest===emptyPending,'S2AE_QUARANTINE');
 // An old registry's own signed expiry still checked by MachineVerifier.
 return {status:'CURRENT_NOT_ADMITTED',head:structuredClone(h),checkpoint:{state:'READY',environment:'synthetic-i1',epoch:h.epoch,revisionRef:h.revisionRef,registryDigest:h.registryDigest,pendingIntents:[],observedAt:v.issuedAt}};
}
// Registry update candidate validation. CAS writer must authenticate the update
// and commit head/registry/retirements/pending intents atomically. No genesis.
// Removed keys are permanently retired by fingerprint, even under a new ID.
export function validateRegistryChange({previous,next,previousRegistry,nextRegistry,previousRetired,nextRetired}){
 const a=head(previous),b=head(next),old=bindRegistry(a,previousRegistry,previousRetired),newKeys=bindRegistry(b,nextRegistry,nextRetired);
 check(b.namespace===a.namespace&&b.sequence===a.sequence+1&&b.epoch>=a.epoch&&b.revisionRef!==a.revisionRef,'S2AE_SEQUENCE');
 const required=new Set(previousRetired);
 for(const [f,k] of old){
  const n=newKeys.get(f);
  if(!n||k.status==='REVOKED'||n.status==='REVOKED')required.add(f);
  if(n)check(k.role===n.role&&k.principal===n.principal&&k.keyId===n.keyId&&k.keyVersion===n.keyVersion,'S2AE_KEY_REBIND');
 }
 for(const [f,k] of newKeys)if(k.status==='REVOKED')required.add(f);
 check([...required].every(f=>nextRetired.includes(f)),'S2AE_RETIREMENT_LOST');
 for(const [f,k] of newKeys)check(k.status!=='ACTIVE'||!required.has(f),'S2AE_KEY_RETIRED');
 return {status:'CHANGE_CANDIDATE_NOT_COMMITTED',previousDigest:digest(a),nextDigest:digest(b)};
}
// Closure is a distinct independent observer role, not sender, executor,
// registry root or permit authority. Exact stored admission and ACK required.
// A signature authenticates observation, not its factual truth: producer must
// establish closed fence + no-effect through independent receiver evidence.
export function verifyClosure({packet,closurePem,observerPem,registryRootPem,registry,expected,current,now}){
 const f=fingerprint(closurePem);
 check(f!==fingerprint(observerPem)&&f!==fingerprint(registryRootPem)&&!registryInfo(registry).has(f),'S2AE_ROLE_SEPARATION');
 const v=authenticated(packet,'CLOSURE',closurePem);
 check(exact(v,['version','kind','outcome','binding','authorityHeadDigest','receiverHeadDigest','evidenceRef','noEffectOccurred','noFurtherEffect','receiverFenceClosed','issuedAt','expiresAt'])&&v.version===1&&v.kind==='CLOSURE'&&['NOT_EXECUTED','REJECTED','SYNTHETIC_FINAL'].includes(v.outcome)&&id(v.evidenceRef)&&v.noEffectOccurred===true&&v.noFurtherEffect===true&&v.receiverFenceClosed===true,'S2AE_CLOSURE');
 fresh(v,now);
 const b=v.binding;
 check(exact(b,['wireVersion','profileDigest','testId','requestId','operationId','intentFingerprint','envelopeDigest','payloadDigest','ackDigest','ackRef','receiverFence','providerRun'])&&b.wireVersion===2&&[b.profileDigest,b.intentFingerprint,b.envelopeDigest,b.payloadDigest,b.ackDigest].every(hex)&&[b.testId,b.requestId,b.operationId,b.ackRef].every(id)&&pos(b.receiverFence)&&exact(b.providerRun,['workflowId','runId','runAttempt','jobId'])&&[b.providerRun.workflowId,b.providerRun.runId,b.providerRun.jobId].every(x=>typeof x==='string'&&/^[1-9][0-9]{0,19}$/.test(x))&&pos(b.providerRun.runAttempt),'S2AE_CLOSURE_BINDING');
 check(expected&&digest(b)===digest(expected.binding)&&v.outcome===expected.outcome&&hex(expected.receiverHeadDigest)&&v.receiverHeadDigest===expected.receiverHeadDigest,'S2AE_CLOSURE_BINDING');
 const h=head(current);
 check(h.state==='READY'&&h.pendingDigest===emptyPending&&h.registryDigest===digest(registry)&&v.authorityHeadDigest===digest(h),'S2AE_CURRENT_BINDING');
 // Must be consumed inside atomic current-authority + receiver-fence + CAS.
 return {status:'CLOSURE_VERIFIED_NOT_COMMITTED',messageDigest:b.payloadDigest,ackDigest:b.ackDigest,envelopeDigest:b.envelopeDigest,receiverFence:b.receiverFence,evidenceRef:b.ackRef,noEffectOccurred:true,noFurtherEffect:true,receiverFenceClosed:true,proofRef:v.evidenceRef,expiresAt:v.expiresAt};
}
