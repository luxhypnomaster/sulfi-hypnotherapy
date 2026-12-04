import {enrollmentDenied as deny} from './enrollment_crypto.mjs';
import {parseInstallationKey} from './resume_crypto.mjs';
export const androidAttestationMethod='ANDROID_KEY_ATTESTATION_V1';
const hex=v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);
const pkg=v=>typeof v==='string'&&v.length<=255&&/^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/.test(v);
const products=['MASTER','CLIENT'];
const opaque=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{43}$/.test(v)&&Buffer.from(v,'base64url').toString('base64url')===v;
function version(v){return typeof v==='string'&&/^[1-9][0-9]{0,18}$/.test(v);}
// Trusted runtime configuration only. No package/signing defaults from old APKs,
// no client-controlled policy, no numeric version inferred from a package name.
export class AndroidBuildPolicy {
 #rules;
 constructor({revision,builds}){
  if(!Number.isSafeInteger(revision)||revision<1||!Array.isArray(builds)||!builds.length||builds.length>64)throw Error('IAM_BUILD_POLICY_INVALID');
  const seen=new Set(),packageOwners=new Map();
  this.#rules=builds.map(b=>{
   if(!b||!products.includes(b.product)||!pkg(b.packageName)||!hex(b.signerSha256)||!version(b.minVersionCode))throw Error('IAM_BUILD_POLICY_INVALID');
   const identity=b.packageName+':'+b.signerSha256;
   if(seen.has(identity)||packageOwners.has(b.packageName)&&packageOwners.get(b.packageName)!==b.product)throw Error('IAM_BUILD_POLICY_AMBIGUOUS');
   seen.add(identity);packageOwners.set(b.packageName,b.product);
   return Object.freeze({product:b.product,packageName:b.packageName,signerSha256:b.signerSha256,minVersionCode:b.minVersionCode});
  });
  this.revision=revision;Object.freeze(this);
 }
 // Existing R1 retains package/signer/method/revision, not APK version. Current
 // signer withdrawal denies future access; minVersion applies only at enrollment.
 // Changing policy requires controlled process replacement and reconciliation.
 accepts(e){
  return !!e&&e.method===androidAttestationMethod&&Number.isSafeInteger(e.policyRevision)&&
   e.policyRevision>=1&&e.policyRevision<=this.revision&&this.#rules.some(b=>
    b.product===e.product&&b.packageName===e.packageName&&b.signerSha256===e.signerSha256);
 }
 async assertCurrent(_c,e){return this.accepts(e);}
 acceptAttested(result,{expectedNonce,expectedProduct,expectedSpki}){
  if(!result||!opaque(expectedNonce)||result.challenge!==expectedNonce||
     !products.includes(expectedProduct)||result.spki!==expectedSpki||
     !['TRUSTED_ENVIRONMENT','STRONG_BOX'].includes(result.securityLevel)||
     result.verifiedBootState!=='VERIFIED'||result.deviceLocked!==true||
     !pkg(result.packageName)||!hex(result.signerSha256)||!version(result.versionCode))deny();
  const {fingerprint}=parseInstallationKey(result.spki);
  const rule=this.#rules.find(b=>b.product===expectedProduct&&b.packageName===result.packageName&&b.signerSha256===result.signerSha256);
  if(!rule||BigInt(result.versionCode)<BigInt(rule.minVersionCode))deny();
  return {product:expectedProduct,keyFingerprint:fingerprint,challenge:expectedNonce,
   packageName:rule.packageName,signerSha256:rule.signerSha256,method:androidAttestationMethod,policyRevision:this.revision};
 }
}
