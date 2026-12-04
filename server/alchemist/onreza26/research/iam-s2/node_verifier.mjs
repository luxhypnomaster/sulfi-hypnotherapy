import {createHash,createPublicKey,verify,sign} from 'node:crypto';
import {createWire} from './wire.mjs';
export const sha256=text=>createHash('sha256').update(text,'utf8').digest('hex');
export const wire=createWire(sha256);
const deny=(code='S2_DENIED')=>{throw Object.assign(Error(code),{code});};
const check=(v,code)=>{if(!v)deny(code);};
const id=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(v);
const deepFrozenCopy=value=>{
 const copy=structuredClone(value);
 const freeze=v=>{if(v!==null&&typeof v==='object'){for(const child of Object.values(v))freeze(child);Object.freeze(v);}return v;};
 return freeze(copy);
};
const active=(k,now)=>k.status==='ACTIVE'&&k.notBefore<=now&&now<k.notAfter;
function keyOf(pem){
 try{
  check(typeof pem==='string'&&pem.startsWith('-----BEGIN PUBLIC KEY-----\n')&&pem.endsWith('-----END PUBLIC KEY-----\n'),'S2_KEY_FORMAT');
  const key=createPublicKey(pem);
  check(key.asymmetricKeyType==='rsa'&&[2048,3072,4096].includes(key.asymmetricKeyDetails.modulusLength)&&key.asymmetricKeyDetails.publicExponent===65537n,'S2_KEY_TYPE');
  check(key.export({format:'pem',type:'spki'})===pem,'S2_KEY_FORMAT');return key;
 }catch{deny('S2_KEY_FORMAT');}
}
export const fingerprint=pem=>createHash('sha256').update(keyOf(pem).export({format:'der',type:'spki'})).digest('hex');
function verifyPacket(kind,p,key,codec=wire){
 codec.packet(p);
 const bytes=Buffer.from(p.signature,'base64url');
 check(bytes.toString('base64url')===p.signature&&bytes.length===key.asymmetricKeyDetails.modulusLength/8,'S2_SIGNATURE_FORMAT');
 check(verify('RSA-SHA256',Buffer.from(codec.signed(kind,p.value),'utf8'),key,bytes),'S2_SIGNATURE');
}
export function signPacket(kind,value,privateKey,codec=wire){
 return {value,signature:sign('RSA-SHA256',Buffer.from(codec.signed(kind,value),'utf8'),privateKey).toString('base64url')};
}
// The independently authenticated latest checkpoint is an injected trust
// boundary, not a JSON field from the remote peer or a local archive.
// This pure verifier returns a binding, NEVER a permission to execute effects.
export class MachineVerifier {
 constructor({registryRootPem,expectedAudience,clock=()=>Math.floor(Date.now()/1000),wireVersion=1}){
  this.wire=Object.freeze(createWire(sha256,{version:wireVersion}));
  check(id(expectedAudience)&&typeof clock==='function','S2_CONFIG');
  this.root=keyOf(registryRootPem);this.rootFingerprint=fingerprint(registryRootPem);
  this.audience=expectedAudience;this.clock=clock;
 }
 verify({envelopePacket,payload,permitPacket,registryPacket,checkpoint,transition=null}){
  const wire=this.wire;
  const now=this.clock();
  const r=wire.registry(wire.packet(registryPacket).value,now);
  verifyPacket('REGISTRY',registryPacket,this.root,wire);
  const registryDigest=wire.digest(r);
  // A signed but superseded registry is not authoritative. Missing independent
  // source or pending mutations close this gate. This is not a storage adapter.
  check(checkpoint&&checkpoint.state==='READY'&&checkpoint.environment===r.environment&&
   checkpoint.epoch===r.epoch&&checkpoint.revisionRef===r.revisionRef&&checkpoint.registryDigest===registryDigest&&
   Array.isArray(checkpoint.pendingIntents)&&checkpoint.pendingIntents.length===0&&
   Number.isSafeInteger(checkpoint.observedAt)&&checkpoint.observedAt<=now&&now-checkpoint.observedAt<=30,'S2_CURRENT_AUTHORITY');
  for(const k of [...r.credentials,...r.authorizers]){
   check(k.fingerprint!==this.rootFingerprint&&fingerprint(k.publicKey)===k.fingerprint,'S2_KEY_BINDING');
  }
  const e=wire.envelope(wire.packet(envelopePacket).value,now);
  check(e.audience===this.audience&&e.environment===r.environment&&e.authorityEpoch===r.epoch&&e.authorityRevisionRef===r.revisionRef,'S2_AUTHORITY_BINDING');
  wire.payload(payload,e.messageType);check(wire.digest(payload)===e.payloadDigest,'S2_PAYLOAD_DIGEST');
  if(wire.version===2)check(payload.profileDigest===e.binding.profileDigest&&payload.requestId===e.requestId&&payload.messageId===e.messageId,'S2_MESSAGE_BINDING');
  const k=r.credentials.find(k=>k.principal===e.principal&&k.keyId===e.keyId&&k.keyVersion===e.keyVersion);
  check(k&&active(k,now)&&k.issuer===e.issuer&&k.audience===e.audience&&k.purpose===e.purpose&&k.messageTypes.includes(e.messageType)&&
   wire.canonical(k.binding)===wire.canonical(e.binding)&&e.issuedAt>=k.notBefore&&e.expiresAt<=k.notAfter,'S2_MACHINE_SCOPE');
  verifyPacket('ENVELOPE',envelopePacket,keyOf(k.publicKey),wire);
  const p=wire.permit(wire.packet(permitPacket).value,now),envelopeDigest=wire.digest(e);
  check(p.envelopeDigest===envelopeDigest&&p.registryDigest===registryDigest&&p.authorityEpoch===r.epoch&&p.authorityRevisionRef===r.revisionRef&&p.audience===e.audience&&p.expiresAt<=e.expiresAt,'S2_PERMIT_BINDING');
  const a=r.authorizers.find(a=>a.keyId===p.keyId&&a.keyVersion===p.keyVersion);
  check(a&&active(a,now)&&a.purpose===e.purpose&&p.issuedAt>=a.notBefore&&p.expiresAt<=a.notAfter,'S2_PERMIT_KEY');
  verifyPacket('PERMIT',permitPacket,keyOf(a.publicKey),wire);
  if(wire.version===2)check(transition===null?p.action==='MESSAGE':p.action==='TRANSITION'&&['TEST_HELLO','TEST_FINAL'].includes(e.messageType)&&p.transitionDigest===wire.digest(transition),'S2_TRANSITION_BINDING');
  else check(transition===null,'S2_TRANSITION_BINDING');
  return deepFrozenCopy({status:'VERIFIED_NOT_ADMITTED',principal:e.principal,messageId:e.messageId,permitId:p.permitId,
   // The trusted receiver gets the exact verified operation dimensions,
   // never an unsigned substitute supplied after cryptographic verification.
   issuer:e.issuer,audience:e.audience,environment:e.environment,purpose:e.purpose,
   keyId:e.keyId,keyVersion:e.keyVersion,approvalRef:p.approvalRef,approvalKeyId:p.keyId,approvalKeyVersion:p.keyVersion,
   payloadDigest:e.payloadDigest,testId:payload.testId,evidenceRef:wire.version===1?payload.evidenceRef:null,binding:e.binding,
   ...(wire.version===2?{wireVersion:2,nonce:payload.nonce,action:p.action,transitionDigest:p.transitionDigest}:{}),
   envelopeDigest,registryDigest,authorityEpoch:r.epoch,authorityRevisionRef:r.revisionRef,requestId:e.requestId,
   operationId:e.operationId,messageType:e.messageType,receiverFence:e.receiverFence,localFence:e.localFence,
   coordinatorEpoch:e.coordinatorEpoch,intentFingerprint:e.intentFingerprint,expiresAt:Math.min(e.expiresAt,p.expiresAt,r.expiresAt)});
 }
}
// Replay handling is a contract for S2-C's atomic durable store. A reservation
// is not execution permission. The port MUST load authority and reserve within
// its real transaction, persist duplicates and return verified durable receipt.
// No local-memory fallback or automatic retry.
export async function verifyAndReserve({verifier,port,raw}){
 check(typeof port?.transaction==='function'&&typeof verifier?.verify==='function','S2_PORT_REQUIRED');
 // Bound actual UTF-8 bytes before parsing, not only JS code units.
 check(typeof raw==='string'&&Buffer.byteLength(raw,'utf8')<=131072,'S2_LENGTH');
 const input=verifier.wire.decode(raw);
 check(input!==null&&typeof input==='object'&&!Array.isArray(input)&&Object.keys(input).length===3&&['envelopePacket','payload','permitPacket'].every(k=>Object.hasOwn(input,k)),'S2_FIELDS');
 return port.transaction(async tx=>{
  check(typeof tx?.currentAuthority==='function'&&typeof tx?.reserve==='function','S2_PORT_REQUIRED');
  const current=await tx.currentAuthority();
  check(current?.registryPacket&&current?.checkpoint,'S2_CURRENT_AUTHORITY');
  const binding=verifier.verify({...input,registryPacket:current.registryPacket,checkpoint:current.checkpoint});
  const result=await tx.reserve(binding);
  check(result&&['RESERVED','DUPLICATE'].includes(result.status)&&result.envelopeDigest===binding.envelopeDigest&&
   id(result.receiptRef),'S2_RESERVATION_UNKNOWN');
  return {status:result.status==='RESERVED'?'RESERVED_NOT_EXECUTED':'DUPLICATE_NOT_EXECUTED',receiptRef:result.receiptRef};
 });
}
