import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {opaqueProof,resumeDigest,newResumeChallenge,resumeTranscript,parseInstallationKey,verifyResumeProof} from './resume_crypto.mjs';
function fixture() {
 const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
 const spki=publicKey.export({format:'der',type:'spki'}).toString('base64url');
 const fingerprint=parseInstallationKey(spki).fingerprint;
 const secret=opaqueProof(),expectedDigest=resumeDigest(secret);
 const challenge=newResumeChallenge({uid:'u',iid:'i',familyId:'f',product:'MASTER',keyVersion:1,environment:'staging',audience:'p22'},100);
 const signature=sign('sha256',resumeTranscript(challenge),privateKey).toString('base64url');
 return {challenge,signature,spki,fingerprint,secret,expectedDigest,now:101};
}
test('real P-256 DER proof and separate account-bound secret',()=>{
 const f=fixture();assert.equal(verifyResumeProof(f),true);
 assert.throws(()=>verifyResumeProof({...f,secret:opaqueProof()}),{code:'IAM_PROOF_DENIED'});
 assert.throws(()=>verifyResumeProof({...f,signature:fixture().signature}),{code:'IAM_PROOF_DENIED'});
 assert.throws(()=>verifyResumeProof({...f,spki:fixture().spki}),{code:'IAM_PROOF_DENIED'});
});
test('signature binds identity, product, installation, family, purpose, environment, audience and key version',()=>{
 const f=fixture();
 for(const [field,value] of Object.entries({uid:'other',iid:'other',product:'CLIENT',familyId:'other',purpose:'ENROLL',environment:'prod',audience:'other',keyVersion:2,nonce:opaqueProof(),challengeId:opaqueProof(),expiresAt:219,createdAt:99})){
  assert.throws(()=>verifyResumeProof({...f,challenge:{...f.challenge,[field]:value}}),{code:'IAM_PROOF_DENIED'},field);
 }
});
test('freshness and canonical encodings, wrong curve, malformed key and secret',()=>{
 const f=fixture(); for(const now of [99,220,221,NaN])assert.throws(()=>verifyResumeProof({...f,now}),{code:'IAM_PROOF_DENIED'});
 assert.throws(()=>verifyResumeProof({...f,secret:f.secret+'='}),{code:'IAM_PROOF_DENIED'});
 assert.throws(()=>parseInstallationKey('AAA'),{code:'IAM_PROOF_DENIED'});
 const wrong=generateKeyPairSync('ec',{namedCurve:'secp384r1'}).publicKey.export({format:'der',type:'spki'}).toString('base64url');
 assert.throws(()=>parseInstallationKey(wrong),{code:'IAM_PROOF_DENIED'});
});
