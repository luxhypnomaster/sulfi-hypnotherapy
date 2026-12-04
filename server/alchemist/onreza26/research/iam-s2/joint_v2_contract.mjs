// Joint §32 semantic contract, controlled only. No transport, storage,
// permission issuer, fence closer, or effect execution. Trusted inputs below
// MUST be obtained inside one current-state backend serialization boundary.
import {wire,fingerprint} from './node_verifier.mjs';
import {verifyGasMessage,verifyGasTransition} from './gas7_projection.mjs';
import {verifyCurrent,verifyClosure} from './authority_evidence.mjs';
const D=wire.digest;
const fail=code=>{throw Object.assign(Error(code),{code});};
const check=(x,c)=>{if(!x)fail(c);};
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(x);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const pos=x=>Number.isSafeInteger(x)&&x>0;
const nat=x=>Number.isSafeInteger(x)&&x>=0;
const exact=(x,ks)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===ks.length&&ks.every(k=>Object.hasOwn(x,k));
const same=(a,b)=>wire.canonical(a)===wire.canonical(b);
const copy=structuredClone;
export function currentForTransaction({currentProof,observerPem,closurePem,registryRootPem,registryPacket,retired,floor,challenge,latestHead,now}){
 // Role separation also covers retired historical fingerprints.
 const fps=[fingerprint(observerPem),fingerprint(closurePem),fingerprint(registryRootPem)];
 const registry=registryPacket.value;
 check(new Set(fps).size===3&&fps.every(f=>!retired.includes(f)&&![...registry.credentials,...registry.authorizers].some(k=>k.fingerprint===f)),'S2J_ROLE_SEPARATION');
 check(challenge?.state==='ISSUED'&&hex(challenge.value)&&id(challenge.audience)&&id(challenge.namespace)&&nat(challenge.expiresAt)&&now<challenge.expiresAt,'S2J_CHALLENGE');
 const v=verifyCurrent({packet:currentProof,observerPem,expected:{namespace:challenge.namespace,audience:challenge.audience,challenge:challenge.value},registry,retired,floor,now});
 check(same(v.head,latestHead),'S2J_LATEST');
 return {checkpoint:v.checkpoint,head:copy(v.head),challenge:challenge.value,expiresAt:Math.min(challenge.expiresAt,currentProof.value.expiresAt)};
}
export function verifyMutationPair({verifier,profile,messagePacket,transitionPacket,transition,anchor,nextState,planTime}){
 check(verifier?.wire?.version===2&&nat(planTime)&&planTime<=verifier.clock(),'S2J_VERSION_TIME');
 const m=verifyGasMessage({verifier,profile,packet:messagePacket});
 const g=verifyGasTransition({verifier,profile,packet:transitionPacket,transition});
 const v=m.verified;
 check(['TEST_HELLO','TEST_FINAL'].includes(v.messageType)&&g.actionDigest===v.envelopeDigest&&g.proofRef!==v.permitId&&
 g.authorityEpoch===v.authorityEpoch&&g.authorityRevisionRef===v.authorityRevisionRef&&
 same(messagePacket.registryPacket.value,transitionPacket.registryPacket.value),'S2J_PERMIT_PAIR');
 check(same(transition.expectedAnchor,anchor)&&transition.nextRevision===anchor.revision+1&&nextState.revision===transition.nextRevision&&nextState.lastAt===planTime&&transition.nextDigest===D(nextState),'S2J_PLAN');
 // planTime and nextState must be deterministically recomputed by the GAS7
 // reducer from the independently read committed state, not caller supplied.
 return {kind:'VERIFIED_PLAN_NOT_COMMITTED',message:m.message,verified:v,guard:g,transition:copy(transition),expiresAt:Math.min(v.expiresAt,g.expiresAt)};
}
export function verifyCommittedAck({verifier,profile,packet,admission}){
 const x=verifyGasMessage({verifier,profile,packet}),v=x.verified;
 check(v.messageType==='TEST_ACK'&&id(admission?.ackRef)&&pos(admission.receiverFence)&&admission.receiverFence===v.receiverFence&&
 v.binding.profileDigest===admission.profileDigest&&v.testId===admission.testId&&v.requestId===admission.requestId&&v.operationId===admission.operationId&&v.intentFingerprint===admission.intentFingerprint&&v.nonce===admission.nonce&&
 same(x.message.payload.receipt,admission.ackReceipt),'S2J_ACK');
 return {kind:'ACK_VERIFIED_NOT_COMMITTED',ackRef:admission.ackRef,ackDigest:D(admission.ackReceipt)};
}
// Separate security metadata, NOT a new business wire message or final receipt.
// The backend establishes a durable marker only after independent irreversible
// fence closure; domain remains held. Verify against exact committed admission.
export function closureExpectation({verifiedFinal,finalMessage,admission,anchor,pending}){
 const v=verifiedFinal,a=admission,p=pending;
 check(v?.wireVersion===2&&v.messageType==='TEST_FINAL'&&v.action==='MESSAGE'&&v.status==='VERIFIED_NOT_ADMITTED'&&D(finalMessage)===v.payloadDigest&&
 v.binding.profileDigest===a.profileDigest&&v.testId===a.testId&&v.requestId===a.requestId&&v.operationId===a.operationId&&v.intentFingerprint===a.intentFingerprint&&v.nonce===a.nonce&&v.receiverFence===a.receiverFence&&
 id(a.ackRef)&&same(finalMessage.payload,{kind:'TEST_FINAL',ackDigest:D(a.ackReceipt)}),'S2J_FINAL_BINDING');
 check(exact(p,['kind','profileDigest','operationId','receiverFence','ackRef','ackDigest','fenceClosureRef','domainHeld','providerRun'])&&p.kind==='CLOSURE_PENDING'&&p.profileDigest===a.profileDigest&&p.operationId===a.operationId&&p.receiverFence===a.receiverFence&&p.ackRef===a.ackRef&&p.ackDigest===D(a.ackReceipt)&&id(p.fenceClosureRef)&&p.domainHeld===true&&same(p.providerRun,a.providerRun),'S2J_CLOSURE_PENDING');
 check(anchor&&id(anchor.namespace)&&id(anchor.anchorRef)&&nat(anchor.revision)&&hex(anchor.stateDigest),'S2J_ANCHOR');
 const receiverHeadDigest=D({anchor,pending:p});
 return {binding:{wireVersion:2,profileDigest:a.profileDigest,testId:a.testId,requestId:a.requestId,operationId:a.operationId,intentFingerprint:a.intentFingerprint,envelopeDigest:v.envelopeDigest,payloadDigest:v.payloadDigest,ackDigest:p.ackDigest,ackRef:a.ackRef,receiverFence:a.receiverFence,providerRun:copy(a.providerRun)},receiverHeadDigest,outcome:'SYNTHETIC_FINAL'};
}
export function verifyFinalClosure({closurePacket,closurePem,observerPem,registryRootPem,registry,currentHead,verifiedFinal,finalMessage,admission,anchor,pending,now}){
 const expected=closureExpectation({verifiedFinal,finalMessage,admission,anchor,pending});
 return verifyClosure({packet:closurePacket,closurePem,observerPem,registryRootPem,registry,expected,current:currentHead,now});
}
// Authenticated read, not business transition. Current proof and message
// verification occur within same transaction; return historical committed
// receipt only after durable metadata commit/readback. No dispatch on miss.
export function statusReadPlan({verifier,profile,packet,businessAnchor,admission}){
 const x=verifyGasMessage({verifier,profile,packet}),v=x.verified;
 check(v.messageType==='TEST_STATUS'&&v.action==='MESSAGE'&&id(businessAnchor?.anchorRef)&&hex(businessAnchor.stateDigest)&&nat(businessAnchor.revision),'S2J_STATUS');
 const match=admission&&v.binding.profileDigest===admission.profileDigest&&v.testId===admission.testId&&v.requestId===admission.requestId&&v.operationId===admission.operationId&&v.intentFingerprint===admission.intentFingerprint&&v.nonce===admission.nonce&&(v.receiverFence===null||v.receiverFence===admission.receiverFence);
 // No leak of other admission or uncommitted state.
 const snapshot=match?{kind:'FOUND',ackRef:admission.ackRef,ackReceipt:copy(admission.ackReceipt),finalRef:admission.finalRef,finalReceipt:copy(admission.finalReceipt)}:{kind:'NOT_FOUND_UNPROVEN'};
 return {kind:'READ_PLAN_NOT_COMMITTED',query:x.query,verified:v,businessAnchor:copy(businessAnchor),snapshot,redispatch:false};
}
// Common metadata contract, not implementation of independent CAS.
// Even duplicate reads use fresh challenge; same principal/message+digest and
// same permit may resolve exact prior receipt only, never new execution.
export function securityAdvance({current,usedChallenges,messageIndex,permitIndex,verified,transitionPermitId=null}){
 check(current?.head&&hex(current.challenge)&&Array.isArray(usedChallenges)&&!usedChallenges.includes(current.challenge),'S2J_CHALLENGE_REPLAY');
 check(verified.authorityEpoch===current.head.epoch&&verified.authorityRevisionRef===current.head.revisionRef&&verified.registryDigest===current.head.registryDigest,'S2J_CURRENT_BINDING');
 const key=verified.principal+':'+verified.messageId;
 const old=messageIndex.get(key),permit=permitIndex.get(verified.permitId);
 if(old)check(old.envelopeDigest===verified.envelopeDigest&&old.permitId===verified.permitId&&permit===key&&id(old.receiptRef),'S2J_REPLAY_CONFLICT');
 else check(!permit,'S2J_REPLAY_CONFLICT');
 if(transitionPermitId!==null)check(!old&&id(transitionPermitId)&&transitionPermitId!==verified.permitId&&!permitIndex.has(transitionPermitId),'S2J_TRANSITION_REPLAY');
 return {kind:'SECURITY_PLAN_NOT_COMMITTED',consumeChallenge:current.challenge,advanceFloor:copy(current.head),messageKey:key,messagePermitId:verified.permitId,transitionPermitId,duplicateReceiptRef:old?.receiptRef??null,expiresAt:Math.min(current.expiresAt,verified.expiresAt)};
}
