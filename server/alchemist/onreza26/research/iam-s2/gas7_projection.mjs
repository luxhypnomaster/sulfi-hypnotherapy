// S2 wire v2 -> GAS7 §30 internal projection. No transport or effects.
// This module accepts trusted configured profile, not a network-selected profile.
import {wire as v1} from './node_verifier.mjs';
const fail=code=>{throw Object.assign(Error(code),{code});};
const check=(v,c)=>{if(!v)fail(c);};
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(x);
const hex=(x,n)=>typeof x==='string'&&x.length===n&&/^[a-f0-9]+$/.test(x);
const num=x=>typeof x==='string'&&/^[1-9][0-9]{0,19}$/.test(x);
const nat=x=>Number.isSafeInteger(x)&&x>=0;
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
export function checkProfile(p,now){
 check(exact(p,['version','purpose','environment','testId','repositoryId','installationId','workflowId','workflowRef','workflowSha','sourceSha','gitRef','jobRef','gasTestRef','machineProfileRef','expiresAt'])&&
 p.version===1&&p.purpose==='SYNTHETIC_ROUNDTRIP'&&p.environment==='synthetic-test'&&[p.testId,p.jobRef,p.gasTestRef,p.machineProfileRef].every(id)&&[p.repositoryId,p.installationId,p.workflowId].every(num)&&[p.workflowSha,p.sourceSha].every(s=>hex(s,40))&&typeof p.gitRef==='string'&&/^refs\/heads\/[A-Za-z0-9][A-Za-z0-9._/-]{0,159}$/.test(p.gitRef)&&!p.gitRef.includes('..')&&!p.gitRef.includes('//')&&!p.gitRef.endsWith('/')&&typeof p.workflowRef==='string'&&/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml@refs\/heads\/[A-Za-z0-9._/-]+$/.test(p.workflowRef)&&p.workflowRef.endsWith('@'+p.gitRef)&&nat(now)&&nat(p.expiresAt)&&p.expiresAt>now,'S2_PROFILE');
 return p;
}
function bindProfile(v,p,now){
 checkProfile(p,now);const e=v.binding.executor;
 check(v.wireVersion===2&&v.status==='VERIFIED_NOT_ADMITTED'&&v.environment==='synthetic-i1'&&v.purpose==='SYNTHETIC_I1'&&v.testId===p.testId&&v.binding.profileDigest===v1.digest(p)&&
 e.repositoryId===p.repositoryId&&e.workflowSha===p.workflowSha&&e.sourceSha===p.sourceSha&&e.ref===p.gitRef&&e.jobRef===p.jobRef&&p.workflowRef.split('@')[0].endsWith('/'+e.workflowRef),'S2_PROFILE_BINDING');
}
// All projections are produced by actual verification within the call,
// never by accepting a caller-provided VERIFIED/ALLOW JSON object.
export function verifyGasMessage({verifier,profile,packet}){
 check(verifier?.wire?.version===2,'S2_VERSION');
 const v=verifier.verify(packet),now=verifier.clock();bindProfile(v,profile,now);
 check(v.action==='MESSAGE','S2_PERMIT_ACTION');
 const m=packet.payload;
 const base={profileDigest:v.binding.profileDigest,proofRef:v.permitId,expiresAt:Math.min(v.expiresAt,profile.expiresAt)};
 if(m.type==='TEST_STATUS'){
  const q={testId:m.testId,requestId:m.requestId,nonce:m.nonce};
  return {query:q,proof:{...base,purpose:'SYNTHETIC_READ',queryDigest:v1.digest(q)},verified:v};
 }
 return {message:structuredClone(m),proof:{...base,purpose:'SYNTHETIC_ROUNDTRIP',messageType:m.type,messageDigest:v.payloadDigest},verified:v};
}
export function verifyGasTransition({verifier,profile,packet,transition}){
 check(verifier?.wire?.version===2,'S2_VERSION');
 check(exact(transition,['namespace','expectedAnchor','nextRevision','nextDigest'])&&id(transition.namespace)&&exact(transition.expectedAnchor,['namespace','revision','stateDigest','anchorRef'])&&transition.expectedAnchor.namespace===transition.namespace&&nat(transition.expectedAnchor.revision)&&id(transition.expectedAnchor.anchorRef)&&hex(transition.expectedAnchor.stateDigest,64)&&nat(transition.nextRevision)&&transition.nextRevision===transition.expectedAnchor.revision+1&&hex(transition.nextDigest,64),'S2_TRANSITION');
 const v=verifier.verify({...packet,transition});bindProfile(v,profile,verifier.clock());
 check(v.action==='TRANSITION','S2_PERMIT_ACTION');
 return {transitionDigest:v.transitionDigest,actionDigest:v.envelopeDigest,proofRef:v.permitId,authorityRevisionRef:v.authorityRevisionRef,authorityEpoch:v.authorityEpoch,expiresAt:Math.min(v.expiresAt,profile.expiresAt)};
}
// Neither the message projection nor transition guard proves closure,
// committed state, OIDC identity or permission to run provider effects.
