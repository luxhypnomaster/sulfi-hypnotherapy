// S2 §33: separate signed marker authorization and factual fence evidence.
// Controlled synthetic purpose only. No signing endpoint or effect executor.
import {wire,fingerprint} from './node_verifier.mjs';
import {authenticated,fresh} from './authority_evidence.mjs';
import {currentForTransaction} from './joint_v2_contract.mjs';
const D=wire.digest;
const check=(v,code)=>{if(!v)throw Object.assign(Error(code),{code});};
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(x);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const nat=x=>Number.isSafeInteger(x)&&x>=0;
const pos=x=>nat(x)&&x>0;
const exact=(x,ks)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===ks.length&&ks.every(k=>Object.hasOwn(x,k));
const same=(a,b)=>wire.canonical(a)===wire.canonical(b);
const tuple=x=>exact(x,['workflowId','runId','runAttempt','jobId'])&&[x.workflowId,x.runId,x.jobId].every(y=>typeof y==='string'&&/^[1-9][0-9]{0,19}$/.test(y))&&pos(x.runAttempt);
// Read from protected committed admission and independently verified provider
// projection. Neither a remote caller nor a signed machine message supplies
// the authoritative prestate, registry, fence state or current challenge.
export function verifyMarkerAuthorization({binding,markerPacket,fencePacket,fenceObservation,authority,trust,verifier,profile,messagePacket,admission,now}){
 const current=currentForTransaction({...authority,...trust,now});
 const registry=authority.registryPacket.value;
 const v=verifier.verify({...messagePacket,registryPacket:authority.registryPacket,checkpoint:current.checkpoint});
 check(v.wireVersion===2&&v.messageType==='TEST_FINAL'&&v.action==='MESSAGE'&&v.status==='VERIFIED_NOT_ADMITTED'&&v.expiresAt>now&&
  v.binding.profileDigest===D(profile)&&v.binding.profileDigest===admission.profileDigest&&v.testId===admission.testId&&v.requestId===admission.requestId&&v.operationId===admission.operationId&&v.intentFingerprint===admission.intentFingerprint&&v.nonce===admission.nonce&&v.receiverFence===admission.receiverFence&&messagePacket.payload.payload.ackDigest===D(admission.ackReceipt),'S2M_FINAL');
 check(exact(binding,['namespace','expectedAnchor','expectedMetadataDigest','authorityHeadDigest','challenge','envelopeDigest','messagePermitId','ackRef','ackDigest','receiverFence','providerRun'])&&id(binding.namespace)&&
 exact(binding.expectedAnchor,['namespace','revision','stateDigest','anchorRef'])&&binding.expectedAnchor.namespace===binding.namespace&&binding.expectedAnchor.revision===1&&hex(binding.expectedAnchor.stateDigest)&&id(binding.expectedAnchor.anchorRef)&&
 hex(binding.expectedMetadataDigest)&&binding.authorityHeadDigest===D(current.head)&&binding.challenge===current.challenge&&binding.envelopeDigest===v.envelopeDigest&&binding.messagePermitId===v.permitId&&id(binding.ackRef)&&binding.ackRef===admission.ackRef&&binding.ackDigest===D(admission.ackReceipt)&&binding.receiverFence===admission.receiverFence&&tuple(binding.providerRun)&&same(binding.providerRun,admission.providerRun),'S2M_BINDING');
 // Independent, durable effect-gate observation. Signature alone does not
 // demonstrate that an actual gate exists or that it was closed.
 const f=authenticated(fencePacket,'FENCE_CLOSED',trust.closurePem);
 check(exact(f,['version','kind','bindingDigest','gateDigest','fenceClosureRef','noEffectOccurred','noFurtherEffect','receiverFenceClosed','issuedAt','expiresAt'])&&f.version===1&&f.kind==='FENCE_CLOSED'&&f.bindingDigest===D(binding)&&hex(f.gateDigest)&&id(f.fenceClosureRef)&&f.noEffectOccurred===true&&f.noFurtherEffect===true&&f.receiverFenceClosed===true,'S2M_FENCE');
 fresh(f,now);
 check(exact(fenceObservation,['namespace','operationId','receiverFence','fenceClosureRef','gateDigest','state','effectCount','domainHeld'])&&fenceObservation.namespace===binding.namespace&&fenceObservation.operationId===v.operationId&&fenceObservation.receiverFence===binding.receiverFence&&fenceObservation.fenceClosureRef===f.fenceClosureRef&&fenceObservation.gateDigest===f.gateDigest&&fenceObservation.state==='IRREVERSIBLY_CLOSED'&&fenceObservation.effectCount===0&&fenceObservation.domainHeld===true,'S2M_GATE');
 // An existing active action authorizer signs a different domain. The FINAL
 // MESSAGE permit itself is not marker authority; neither is the fence proof.
 const raw=markerPacket?.value;
 const k=registry.authorizers.find(a=>a.keyId===raw?.keyId&&a.keyVersion===raw?.keyVersion);
 check(k&&k.status==='ACTIVE'&&k.purpose==='SYNTHETIC_I1'&&k.notBefore<=now&&now<k.notAfter&&!authority.retired.includes(k.fingerprint)&&fingerprint(k.publicKey)===k.fingerprint,'S2M_AUTHORIZER');
 const a=authenticated(markerPacket,'MARKER_PERMIT',k.publicKey);
 check(exact(a,['version','kind','purpose','decision','authorizationId','approvalRef','keyId','keyVersion','bindingDigest','fenceProofDigest','issuedAt','expiresAt'])&&a.version===1&&a.kind==='MARKER_PERMIT'&&a.purpose==='SYNTHETIC_I1'&&a.decision==='ALLOW'&&id(a.authorizationId)&&a.authorizationId!==v.permitId&&id(a.approvalRef)&&a.bindingDigest===D(binding)&&a.fenceProofDigest===D(fencePacket)&&a.issuedAt>=k.notBefore&&a.expiresAt<=k.notAfter&&a.issuedAt>=f.issuedAt,'S2M_PERMIT');
 fresh(a,now);
 return {status:'VERIFIED_MARKER_AUTHORIZATION',bindingDigest:D(binding),authorizationId:a.authorizationId,fenceClosureRef:f.fenceClosureRef,noEffectOccurred:true,noFurtherEffect:true,receiverFenceClosed:true,expiresAt:Math.min(a.expiresAt,f.expiresAt,current.expiresAt,v.expiresAt)};
}
// The backend re-verifies raw packets and current gate observation in the same
// serialization boundary, checks global marker/message/transition permit IDs,
// and persists the evidence and exact marker before replying. No implicit
// rebind when the FINAL envelope expires; keep domain held.
