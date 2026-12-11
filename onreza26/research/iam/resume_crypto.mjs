import {createPublicKey, createHash, randomBytes, timingSafeEqual, verify} from 'node:crypto';

// Isolated protocol core. No HTTP handlers or session-token issuer use this module yet.
const id = /^[A-Za-z0-9_-]{1,128}$/;
const products = new Set(['MASTER','CLIENT','PRO']);
const deny = () => { const error=new Error('IAM_PROOF_DENIED'); error.code='IAM_PROOF_DENIED'; error.status=401; throw error; };
const sha = bytes => createHash('sha256').update(bytes).digest();
export const opaqueProof = () => randomBytes(32).toString('base64url');

function decode(value, min, max) {
 if(typeof value!=='string' || value.length>Math.ceil(max*4/3) || !/^[A-Za-z0-9_-]+$/.test(value)) deny();
 const bytes=Buffer.from(value,'base64url');
 if(bytes.length<min || bytes.length>max || bytes.toString('base64url')!==value) deny();
 return bytes;
}

export function parseInstallationKey(spki) {
 try {
  const bytes=decode(spki,1,512);
  const key=createPublicKey({key:bytes,format:'der',type:'spki'});
  if(key.asymmetricKeyType!=='ec' || key.asymmetricKeyDetails?.namedCurve!=='prime256v1' ||
     !key.export({format:'der',type:'spki'}).equals(bytes)) deny();
  return {key,fingerprint:sha(bytes).toString('hex')};
 } catch {deny();}
}

export function resumeDigest(value) {
 return sha(decode(value,32,32)).toString('hex');
}
export function checkResumeSecret(value, expected) {
 if(typeof expected!=='string'|| !/^[0-9a-f]{64}$/.test(expected))deny();
 if(!timingSafeEqual(Buffer.from(resumeDigest(value),'hex'),Buffer.from(expected,'hex')))deny();
}

// A fixed ordered array avoids object-property-order ambiguity across Node/Android.
// All claims are constructed from server-verified records, never trusted from the body.
// Enrollment uses a separate domain and must bind independently verified identity and
// product evidence; it is deliberately not exposed by this renewal-only preview.
export function resumeTranscript(c) {
 if(!c || c.purpose!=='P22_RESUME_V1' ||
    ![c.uid,c.iid,c.familyId,c.environment,c.audience].every(v=>typeof v==='string'&&id.test(v)) ||
    !products.has(c.product) || !Number.isSafeInteger(c.keyVersion)||c.keyVersion<1 ||
    !Number.isSafeInteger(c.expiresAt)||c.expiresAt<1 ||
    !Number.isSafeInteger(c.createdAt)||c.createdAt<0||
    c.expiresAt<=c.createdAt||c.expiresAt-c.createdAt>120)deny();
 decode(c.challengeId,32,32);decode(c.nonce,32,32);
 return Buffer.from(JSON.stringify(['P22_RESUME_V1',c.environment,c.audience,c.challengeId,c.nonce,
  c.uid,c.iid,c.product,c.familyId,c.keyVersion,c.createdAt,c.expiresAt]),'utf8');
}
export function newResumeChallenge(binding, now) {
 const challenge={purpose:'P22_RESUME_V1',environment:binding.environment,audience:binding.audience,
  uid:binding.uid,iid:binding.iid,product:binding.product,familyId:binding.familyId,keyVersion:binding.keyVersion,
  challengeId:opaqueProof(),nonce:opaqueProof(),createdAt:now,expiresAt:now+120};
 resumeTranscript(challenge);
 return challenge;
}
export function verifyResumeProof({challenge,signature,spki,fingerprint,secret,expectedDigest,now}) {
 if(!Number.isSafeInteger(now)||now<challenge?.createdAt||now>=challenge?.expiresAt)deny();
 checkResumeSecret(secret,expectedDigest);
 const {key,fingerprint:actual}=parseInstallationKey(spki);
 if(actual!==fingerprint)deny();
 const bytes=decode(signature,8,80);
 if(!verify('sha256',resumeTranscript(challenge),{key,dsaEncoding:'der'},bytes))deny();
 // Caller must still atomically consume the challenge and verify all current authority
 // and revocation generations in SQL before any short-lived session is issued.
 return true;
}
