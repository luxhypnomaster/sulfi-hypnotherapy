import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {AndroidBuildPolicy,androidAttestationMethod} from './android_build_policy.mjs';
import {AndroidRevocations,createAndroidAttestationVerifier} from './android_attestation.mjs';
import {opaqueProof} from './resume_crypto.mjs';
const config={revision:3,builds:[{product:'MASTER',packageName:'synthetic.master',signerSha256:'a'.repeat(64),minVersionCode:'1'},
 {product:'CLIENT',packageName:'synthetic.client',signerSha256:'b'.repeat(64),minVersionCode:'2'}]};
test('Android verified evidence requires correct nonce, key, hardware, boot, package and signing policy',async()=>{
 const policy=new AndroidBuildPolicy(config);
 const {publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
 const spki=publicKey.export({format:'der',type:'spki'}).toString('base64url'),nonce=opaqueProof();
 const verified={status:'VERIFIED',challenge:nonce,spki,securityLevel:'TRUSTED_ENVIRONMENT',verifiedBootState:'VERIFIED',
  deviceLocked:true,packageName:'synthetic.client',signerSha256:'b'.repeat(64),versionCode:'2'};
 let result=verified;
 const verifier=createAndroidAttestationVerifier({policy,revocations:{current:async()=>['a1']},runVerifier:async q=>{
  assert.equal(q.expectedNonce,nonce);assert.deepEqual(q.revokedSerials,['a1']);return result;
 }});
 const input={attestation:{certificates:['AA==','AQ==','Ag==']},expectedNonce:nonce,expectedProduct:'CLIENT',expectedSpki:spki};
 const proof=await verifier(input);
 assert.equal(proof.method,androidAttestationMethod);assert.equal(proof.policyRevision,3);
 assert.equal(await policy.assertCurrent(null,proof),true);
 assert.equal(new AndroidBuildPolicy({revision:4,builds:[config.builds[0]]}).accepts(proof),false);
 for(const change of [{challenge:opaqueProof()},{spki:'invalid'},{securityLevel:'SOFTWARE'},{verifiedBootState:'UNVERIFIED'},
  {deviceLocked:false},{packageName:'synthetic.master'},{signerSha256:'a'.repeat(64)},{versionCode:'1'},{versionCode:'0'},{status:'DENIED'}]){
  result={...verified,...change};await assert.rejects(verifier(input));
 }
 result=verified;
 await assert.rejects(verifier({...input,expectedProduct:'MASTER'}));
 await assert.rejects(verifier({...input,attestation:{...input.attestation,status:'VERIFIED'}}));
 assert.throws(()=>new AndroidBuildPolicy({revision:3,builds:[config.builds[0],{...config.builds[0],product:'CLIENT'}]}),/AMBIGUOUS/);
});
test('revocation source is fixed, cached only on demand and fails closed on expired cache',async()=>{
 let time=1000,calls=0,broken=false;
 const list=new AndroidRevocations({clock:()=>time,fetcher:async(url,options)=>{
  calls++;assert.equal(url,'https://android.googleapis.com/attestation/status');assert.equal(options.redirect,'error');
  if(broken)throw Error('provider unavailable');
  return new Response(JSON.stringify({entries:{a1:{status:'REVOKED'},b2:{status:'SUSPENDED'}}}),{headers:{'Cache-Control':'public, max-age=60','Age':'10'}});
 }});
 assert.deepEqual(await Promise.all([list.current(),list.current()]),[['a1','b2'],['a1','b2']]);assert.equal(calls,1);
 time=50000;assert.deepEqual(await list.current(),['a1','b2']);assert.equal(calls,1);
 time=52000;broken=true;await assert.rejects(list.current(),{code:'IAM_ATTESTATION_UNAVAILABLE'});assert.equal(calls,2);
});
