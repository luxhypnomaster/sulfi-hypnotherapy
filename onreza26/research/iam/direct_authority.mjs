// Read-only canonical Docs authority + real local SQL device/session proofs.
// Unknown accounts can register as CLIENT only; no synthetic STAFF grant.
import {AsyncLocalStorage} from 'node:async_hooks';
import {effectiveLinkRole} from './r1-authority-codec.mjs';
const deny=()=>{const e=Error('IAM_EXTERNAL_GRANT_DENIED');e.code='IAM_EXTERNAL_GRANT_DENIED';e.status=403;throw e;};
const headFields=['scope','epoch','sequence','digest','operationId'];
const validHead=h=>h&&Object.keys(h).length===headFields.length&&headFields.every(k=>Object.hasOwn(h,k))&&
 Number.isSafeInteger(h.sequence)&&h.sequence>=1&&/^[a-f0-9]{64}$/.test(h.digest)&&
 [h.scope,h.epoch,h.operationId].every(v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,180}$/.test(v));
const equal=(a,b)=>headFields.every(k=>a[k]===b[k]);
export function createDirectAuthority({reader,acceptHead,ownerSubject}){
 if(typeof reader?.readCurrent!=='function'||typeof acceptHead!=='function'||typeof ownerSubject!=='string')throw Error('IAM_DIRECT_AUTHORITY_CONFIG');
 const context=new AsyncLocalStorage();
 let tail=Promise.resolve();
 const current=()=>{const v=context.getStore();if(!v?.active)deny();return v.snapshot.record.authority;};
 function inspect(p,b){
  if(!b||b.issuer!=='https://accounts.google.com'||!['MASTER','CLIENT'].includes(b.product)||b.scope!=='client:public')deny();
  const a=p.accounts.find(x=>x.issuer===b.issuer&&x.subject===b.subject);
  const knownUid=b.uid??b.existingUid;
  if((a&&(a.blocked||(knownUid!=null&&knownUid!==a.uid)))||(!a&&(b.subject===ownerSubject||p.accounts.some(x=>x.uid===knownUid))))deny();
  const d=p.installations.find(x=>x.iid===b.iid),key=p.installations.find(x=>x.keyFingerprint===b.keyFingerprint);
  if(key&&key.iid!==b.iid)deny();
  const l=p.links.find(x=>x.iid===b.iid&&x.uid===a?.uid);
  if(d&&(d.blocked||d.product!==b.product||d.deviceMode!=='PERSONAL'||d.keyFingerprint!==b.keyFingerprint||
     d.keyVersion!==b.keyVersion||!a||!l||l.status!=='ACTIVE'||
     p.links.some(x=>x.iid===b.iid&&x.uid!==a.uid&&x.status==='ACTIVE')))deny();
  return {a,d,l};
 }
 function authorizeLocalEnrollment(b){
  const {a,d}=inspect(current(),b);
  if(d&&(d.publicKeySpki!==b.publicKeySpki||d.packageName!==b.evidence?.packageName||
     d.signerSha256!==b.evidence?.signerSha256||d.verificationMethod!==b.evidence?.method||
     d.verificationPolicyRevision!==String(b.evidence?.policyRevision)))deny();
  return a??null;
 }
 function assertGrant(b){
  let x;try{x=inspect(current(),b);}catch{return false;}
  const {a,d,l}=x;
  if(!a)return b.role==='CLIENT'&&b.accountRole==='CLIENT'&&b.canManageSubordinateRoles===false;
  if(a.role!==b.accountRole||a.roleVersion!==b.roleVersion||a.canManageSubordinateRoles!==b.accountCanManageSubordinateRoles||
     a.userGeneration!==b.userGeneration)return false;
  if(d&&(d.installationGeneration!==b.installationGeneration||l.trustRevision!==b.trustRevision))return false;
  if(b.role==='CLIENT')return b.canManageSubordinateRoles===false;
  // First OWNER is exactly the existing Docs principal; actual Google and JVM
  // proof, bound SQL session and active local device are independently required.
  if(b.product==='MASTER'&&a.role==='OWNER'&&a.subject===ownerSubject&&b.role==='OWNER')
   return b.canManageSubordinateRoles===false;
  return !!l&&b.role===effectiveLinkRole(a,l)&&b.canManageSubordinateRoles===(b.role==='ADMIN'&&a.canManageSubordinateRoles);
 }
 async function withCurrent(_purpose,perform){
  if(context.getStore()||typeof perform!=='function')deny();
  // Serialize one local writer's request against the current registry head.
  const run=tail.then(async()=>{
   const snapshot=await reader.readCurrent();
   const owners=snapshot.record.authority.accounts.filter(x=>x.role==='OWNER');
   if(owners.length!==1||owners[0].subject!==ownerSubject||owners[0].blocked)deny();
   await acceptHead(snapshot.head,snapshot.record.previous);
   const v={snapshot,active:true};
   try{return await context.run(v,perform);}finally{v.active=false;}
  });
  tail=run.catch(()=>{});return run;
 }
 return Object.freeze({authorizeLocalEnrollment,assertGrant,withCurrent});
}
// Persist only the latest authenticated Docs head; this is a security floor,
// not a deployment journal. No rollback or same-sequence alternate record.
export function checkDirectHead(old,next,previous){
 if(!validHead(old)||!validHead(next)||old.scope!==next.scope||old.epoch!==next.epoch)throw Error('IAM_DIRECT_REGISTRY_CONFLICT');
 if(next.sequence===old.sequence&&equal(old,next))return false;
 if(next.sequence===old.sequence+1&&previous===old.digest)return true;
 throw Error('IAM_DIRECT_REGISTRY_CONFLICT');
}
