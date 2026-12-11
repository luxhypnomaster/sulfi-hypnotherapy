import {createHash,verify} from 'node:crypto';
import {opaqueProof,parseInstallationKey,resumeDigest} from './resume_crypto.mjs';

export const enrollmentDenied=()=>{const e=new Error('IAM_ENROLLMENT_DENIED');e.code='IAM_ENROLLMENT_DENIED';e.status=401;throw e;};
const id=/^[A-Za-z0-9_-]{1,128}$/;
const hash=value=>createHash('sha256').update(value).digest('hex');
const isOpaque=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{43}$/.test(v)&&Buffer.from(v,'base64url').toString('base64url')===v;
export function enrollmentTranscript(ch) {
 if(!ch || !['REGISTER','LINK'].includes(ch.purpose) ||
    !['MASTER','CLIENT','PRO'].includes(ch.product) ||
    ![ch.iid,ch.environment,ch.audience].every(v=>typeof v==='string'&&id.test(v)) ||
    !isOpaque(ch.challengeId)||!isOpaque(ch.nonce) ||
    !Number.isSafeInteger(ch.createdAt)||ch.createdAt<0 ||
    !Number.isSafeInteger(ch.expiresAt)||ch.expiresAt<=ch.createdAt||ch.expiresAt-ch.createdAt>600 ||
    (ch.purpose==='REGISTER'?ch.existingKeyVersion!==null:
     !Number.isSafeInteger(ch.existingKeyVersion)||ch.existingKeyVersion<1))enrollmentDenied();
 return ['P22_ENROLL_V1',ch.environment,ch.audience,ch.purpose,ch.challengeId,ch.nonce,
  ch.iid,ch.product,ch.existingKeyVersion,ch.createdAt,ch.expiresAt];
}
export function enrollmentNonces(ch) {
 const base=enrollmentTranscript(ch);
 const derive=label=>createHash('sha256').update(JSON.stringify([label,...base])).digest('base64url');
 return {googleNonce:derive('P22_GOOGLE_NONCE_V1'),attestationNonce:derive('P22_ANDROID_ATTESTATION_V1')};
}
export function newEnrollmentChallenge({purpose,iid,product,environment,audience,existingKeyVersion},now) {
 const ch={purpose,iid,product,environment,audience,existingKeyVersion,
  challengeId:opaqueProof(),nonce:opaqueProof(),createdAt:now,expiresAt:now+600};
 return {...ch,...enrollmentNonces(ch)};
}
export function enrollmentProofBytes(ch,{idToken,spki,secret}) {
 const {fingerprint}=parseInstallationKey(spki);
 if(typeof idToken!=='string'||idToken.length>16384||
    !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(idToken))enrollmentDenied();
 return Buffer.from(JSON.stringify([...enrollmentTranscript(ch),fingerprint,hash(idToken),resumeDigest(secret)]),'utf8');
}
export function assertEnrollmentProof(ch,{idToken,spki,secret,signature}) {
 const {key,fingerprint}=parseInstallationKey(spki);
 if(typeof signature!=='string'||signature.length>108||!/^[A-Za-z0-9_-]+$/.test(signature))enrollmentDenied();
 const bytes=Buffer.from(signature,'base64url');
 if(bytes.length<8||bytes.length>80||bytes.toString('base64url')!==signature ||
    !verify('sha256',enrollmentProofBytes(ch,{idToken,spki,secret}),{key,dsaEncoding:'der'},bytes))enrollmentDenied();
 return {fingerprint,secretDigest:resumeDigest(secret)};
}
