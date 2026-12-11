import {createR1AuthorityCodec,effectiveLinkRole} from './r1-authority-codec.mjs';
import {parseInstallationKey} from './resume_crypto.mjs';
// Exact canonical GAS7 BASE/STAFF codec mirror.
// This adapter only narrows current GAS7 grants against verified local evidence.
const fail=()=>{const e=new Error('IAM_EXTERNAL_GRANT_DENIED');e.code='IAM_EXTERNAL_GRANT_DENIED';e.status=403;throw e;};
const scope='client:public';
export function createGas7R1Bindings(ownerSubject){
 const codec=createR1AuthorityCodec({ownerSubject});
 function normalizeAuthority(raw){
  const payload=codec.normalizeAuthority(raw);
  for(const d of payload.installations){
   if(parseInstallationKey(d.publicKeySpki).fingerprint!==d.keyFingerprint)fail();
  }
  return payload;
 }
 function select(payload,b){
  if(!b||b.scope!==scope||!['CLIENT','MASTER'].includes(b.product)||b.issuer!=='https://accounts.google.com')return null;
  const a=payload.accounts.find(x=>x.issuer===b.issuer&&x.subject===b.subject);
  const d=payload.installations.find(x=>x.iid===b.iid);
  const l=payload.links.find(x=>x.uid===a?.uid&&x.iid===b.iid);
  if(!a||!d||!l||a.blocked||d.blocked||d.deviceMode!=='PERSONAL'||l.deviceMode!=='PERSONAL'||
     d.product!==b.product||l.product!==b.product||l.status!=='ACTIVE'||
     d.keyFingerprint!==b.keyFingerprint||d.keyVersion!==b.keyVersion)return null;
  return {a,d,l};
 }
 function verifyGrant(payload,b){
  const x=select(payload,b);if(!x)return false;
  const {a,d,l}=x,role=effectiveLinkRole(a,l);
  return a.uid===b.uid&&role===b.role&&a.roleVersion===b.roleVersion&&
    (b.accountRole===undefined||b.accountRole===a.role&&b.accountCanManageSubordinateRoles===a.canManageSubordinateRoles)&&
    b.canManageSubordinateRoles===(role==='ADMIN'&&a.canManageSubordinateRoles)&&
    a.userGeneration===b.userGeneration&&d.installationGeneration===b.installationGeneration&&
    l.trustRevision===b.trustRevision;
 }
 function resolveEnrollmentGrant(payload,b){
  const x=select(payload,b);
  if(!x||!['REGISTER','LINK'].includes(b.purpose)||
    b.existingUid!==null&&b.existingUid!==x.a.uid)return null;
  const {a,d,l}=x;
  // Enrollment proof is verified by EnrollmentRepository before this call.
  // Never substitute registry metadata for fresh Google/key/attestation proof.
  if(b.publicKeySpki!==d.publicKeySpki||!b.evidence||
    b.evidence.product!==d.product||b.evidence.keyFingerprint!==d.keyFingerprint||
    b.evidence.packageName!==d.packageName||b.evidence.signerSha256!==d.signerSha256||
    b.evidence.method!==d.verificationMethod||
    String(b.evidence.policyRevision)!==d.verificationPolicyRevision)return null;
  return {uid:a.uid,role:a.role,roleVersion:a.roleVersion,canManageSubordinateRoles:a.canManageSubordinateRoles,
   userGeneration:a.userGeneration,installationGeneration:d.installationGeneration,
   trustRevision:l.trustRevision,keyVersion:d.keyVersion};
 }
 function resolveEnrollmentUid(payload,b){return resolveEnrollmentGrant(payload,b)?.uid??null;}
 function resolveEnrollmentDevice(payload,{iid,product}){
  const d=payload.installations.find(x=>x.iid===iid&&x.product===product);
  if(!d||d.blocked||d.deviceMode!=='PERSONAL'||!payload.links.some(l=>l.iid===iid&&l.product===product&&l.status==='ACTIVE'&&
    payload.accounts.some(a=>a.uid===l.uid&&!a.blocked)))return null;
  return {iid:d.iid,product:d.product,device_mode:d.deviceMode,blocked:d.blocked,generation:d.installationGeneration,
   key_version:d.keyVersion,public_key_spki:Buffer.from(d.publicKeySpki,'base64url'),key_fingerprint:d.keyFingerprint,
   package_name:d.packageName,signer_sha256:d.signerSha256,verification_method:d.verificationMethod,
   verification_policy_revision:d.verificationPolicyRevision};
 }
 return Object.freeze({normalizeAuthority,verifyGrant,resolveEnrollmentUid,resolveEnrollmentGrant,resolveEnrollmentDevice});
}
