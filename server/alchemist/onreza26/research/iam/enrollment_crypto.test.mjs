import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {opaqueProof} from './resume_crypto.mjs';
import {newEnrollmentChallenge,enrollmentNonces,enrollmentProofBytes,assertEnrollmentProof} from './enrollment_crypto.mjs';
test('enrollment binds Google token, key, product, account secret, challenge and purpose',()=>{
 const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
 const spki=publicKey.export({format:'der',type:'spki'}).toString('base64url');
 const ch=newEnrollmentChallenge({purpose:'REGISTER',iid:'i',product:'MASTER',environment:'test',audience:'p22',existingKeyVersion:null},100);
 const input={idToken:'test.jwt.token',spki,secret:opaqueProof()};
 const signature=sign('sha256',enrollmentProofBytes(ch,input),privateKey).toString('base64url');
 const proof={...input,signature};
 assert.equal(assertEnrollmentProof(ch,proof).fingerprint.length,64);
 assert.notEqual(enrollmentNonces(ch).googleNonce,enrollmentNonces(ch).attestationNonce);
 for(const change of [{product:'CLIENT'},{iid:'other'},{environment:'prod'},{purpose:'LINK',existingKeyVersion:1},{nonce:opaqueProof()}]){
  assert.throws(()=>assertEnrollmentProof({...ch,...change},proof));
 }
 assert.throws(()=>assertEnrollmentProof(ch,{...proof,idToken:'other.jwt.token'}));
 assert.throws(()=>assertEnrollmentProof(ch,{...proof,secret:opaqueProof()}));
 assert.throws(()=>assertEnrollmentProof(ch,{...proof,signature:signature+'='}));
});
