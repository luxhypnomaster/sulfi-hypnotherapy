// Canonical projection of existing R1 SQL identity/authority/device/trust fields.
// Policy mirrors admin_iam.mjs, renewable_admin.mjs and trust_control.mjs.
// No new identity provider, role hierarchy, SQL writer or enrollment proof.
const fail=code=>{throw Error(code);};
const exact=(v,k)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.prototype.hasOwnProperty.call(v,x));
const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x);
const sha=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const maxRev='9223372036854775807';
const rev=x=>typeof x==='string'&&/^(0|[1-9][0-9]{0,18})$/.test(x)&&(x.length<maxRev.length||x<=maxRev);
const positive=x=>rev(x)&&x!=='0';
const inc=x=>{if(!rev(x)||x===maxRev)fail('AUTHORITY_REVISION_LIMIT');let a=x.split(''),i=a.length-1;while(i>=0&&a[i]==='9'){a[i]='0';i--;}if(i<0)a.unshift('1');else a[i]=String(Number(a[i])+1);return a.join('');};
const role=x=>['OWNER','ADMIN','EDITOR','CLIENT','AUTHOR'].includes(x);
const product=x=>['MASTER','CLIENT','PRO'].includes(x);
const mode=x=>['PERSONAL','SHARED'].includes(x);
const bool=x=>typeof x==='boolean';
const cmp=(a,b)=>a<b?-1:a>b?1:0;
const text=(x,max)=>typeof x==='string'&&x.length>0&&x.length<=max&&!/[\u0000-\u001f\u007f]/.test(x);
const subject=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,256}$/.test(x)&&!['constructor','prototype','__proto__'].includes(x);
const ak=['uid','issuer','subject','role','roleVersion','canManageSubordinateRoles','blocked','userGeneration'];
const dk=['iid','product','deviceMode','publicKeySpki','keyFingerprint','keyVersion','verificationMethod','verificationPolicyRevision','packageName','signerSha256','blocked','installationGeneration'];
const lk=['uid','iid','product','deviceMode','status','trustRevision'];
const copy=(v,k)=>Object.fromEntries(k.map(x=>[x,v[x]]));
// Missing scope is legacy BASE, never evidence of staff admission. Keep the
// original canonical bytes for legacy records; explicit fields are new writes.
export function effectiveLinkRole(a,l){
 return l?.product==='MASTER'&&l.admissionScope==='STAFF'&&l.staffRoleVersion===a?.roleVersion&&
  ['OWNER','ADMIN','EDITOR'].includes(a?.role)?a.role:'CLIENT';
}
function demote(l){
 if(l.product==='MASTER'&&l.admissionScope==='STAFF'){
  l.admissionScope='BASE';delete l.staffRoleVersion;l.trustRevision=inc(l.trustRevision);
 }
}
export function createR1AuthorityCodec({ownerSubject}){
 if(!subject(ownerSubject))fail('AUTHORITY_OWNER_CONFIG');
 function normalizeAuthority(v){
  if(!exact(v,['schemaVersion','securityRevision','accounts','installations','links'])||v.schemaVersion!==1||!rev(v.securityRevision)||
     ![v.accounts,v.installations,v.links].every(Array.isArray)||
     v.accounts.length>2048||v.installations.length>2048||v.links.length>4096)fail('AUTHORITY_PAYLOAD');
  const accounts=new Map(),subjects=new Set(),devices=new Map(),fingerprints=new Set(),links=new Set(),personal=new Set();
  let owners=0;
  for(const a of v.accounts){
   if(!exact(a,ak)||!id(a.uid)||a.issuer!=='https://accounts.google.com'||!subject(a.subject)||
      !role(a.role)||!Number.isSafeInteger(a.roleVersion)||a.roleVersion<1||!bool(a.canManageSubordinateRoles)||
      (a.canManageSubordinateRoles&&a.role!=='ADMIN')||!bool(a.blocked)||!positive(a.userGeneration)||
      accounts.has(a.uid)||subjects.has(a.subject)||(a.role==='OWNER')!==(a.subject===ownerSubject))fail('AUTHORITY_ACCOUNT');
   if(a.role==='OWNER')owners++;
   accounts.set(a.uid,copy(a,ak));subjects.add(a.subject);
  }
  if(owners!==1)fail('AUTHORITY_OWNER_REQUIRED');
  for(const d of v.installations){
   if(!exact(d,dk)||!id(d.iid)||!product(d.product)||!mode(d.deviceMode)||(d.deviceMode==='SHARED'&&d.product!=='PRO')||
      typeof d.publicKeySpki!=='string'||!/^[A-Za-z0-9_-]{1,683}$/.test(d.publicKeySpki)||!sha(d.keyFingerprint)||!positive(d.keyVersion)||
      !text(d.verificationMethod,64)||!positive(d.verificationPolicyRevision)||!text(d.packageName,255)||!sha(d.signerSha256)||
      !bool(d.blocked)||!rev(d.installationGeneration)||devices.has(d.iid)||fingerprints.has(d.keyFingerprint))fail('AUTHORITY_INSTALLATION');
   // SPKI/fingerprint/attestation require independent cryptographic verification.
   devices.set(d.iid,copy(d,dk));fingerprints.add(d.keyFingerprint);
  }
  const normalizedLinks=[];
  for(const l of v.links){
   const d=devices.get(l?.iid),k=l?.uid+':'+l?.iid;
   const scoped=Object.prototype.hasOwnProperty.call(l??{},'admissionScope'),staff=l?.admissionScope==='STAFF';
   const keys=scoped?[...lk,'admissionScope',...(staff?['staffRoleVersion']:[])]:lk;
   if(!exact(l,keys)||scoped&&(!['BASE','STAFF'].includes(l.admissionScope)||staff&&(l.product!=='MASTER'||l.deviceMode!=='PERSONAL'||l.status!=='ACTIVE'||!Number.isSafeInteger(l.staffRoleVersion)||l.staffRoleVersion<1||l.staffRoleVersion!==accounts.get(l.uid)?.roleVersion||accounts.get(l.uid)?.blocked||d?.blocked||!['OWNER','ADMIN','EDITOR'].includes(accounts.get(l.uid)?.role)))||!accounts.has(l.uid)||!d||d.product!==l.product||d.deviceMode!==l.deviceMode||
      !['PENDING','ACTIVE','REVOKED','BLOCKED'].includes(l.status)||!positive(l.trustRevision)||links.has(k)||
      (l.status==='ACTIVE'&&l.deviceMode==='PERSONAL'&&personal.has(l.iid)))fail('AUTHORITY_LINK');
   links.add(k);if(l.status==='ACTIVE'&&l.deviceMode==='PERSONAL')personal.add(l.iid);
   normalizedLinks.push(copy(l,keys));
  }
  const out={schemaVersion:1,securityRevision:v.securityRevision,
   accounts:[...accounts.values()].sort((a,b)=>cmp(a.uid,b.uid)),
   installations:[...devices.values()].sort((a,b)=>cmp(a.iid,b.iid)),
   links:normalizedLinks.sort((a,b)=>cmp(a.uid,b.uid)||cmp(a.iid,b.iid))};
  if(JSON.stringify(out).length>131072)fail('AUTHORITY_CAPACITY');
  return out;
 }
 // Only output of a real independent proof verifier; derive role from current registry.
 function resolveMaster(payload,verified,now){
  if(verified?.verified!==true||verified.issuer!=='https://accounts.google.com'||!id(verified.uid)||!id(verified.iid)||
    verified.product!=='MASTER'||!Number.isSafeInteger(verified.expiresAtMs)||verified.expiresAtMs<=now)fail('AUTHORITY_ACTOR_DENIED');
  const a=payload.accounts.find(x=>x.uid===verified.uid),d=payload.installations.find(x=>x.iid===verified.iid);
  const l=payload.links.find(x=>x.uid===verified.uid&&x.iid===verified.iid);
  if(!a||!d||!l||a.issuer!==verified.issuer||a.subject!==verified.subject||a.blocked||d.blocked||d.product!=='MASTER'||
    l.status!=='ACTIVE'||l.product!=='MASTER'||l.deviceMode!==d.deviceMode||!['OWNER','ADMIN'].includes(effectiveLinkRole(a,l))||
    a.roleVersion!==verified.roleVersion||a.userGeneration!==verified.userGeneration||
    d.keyFingerprint!==verified.keyFingerprint||d.keyVersion!==verified.keyVersion||
    d.installationGeneration!==verified.installationGeneration||l.trustRevision!==verified.trustRevision)fail('AUTHORITY_ACTOR_DENIED');
  return {verified:true,uid:a.uid,iid:d.iid,principalRef:a.uid,role:a.role,
   canManageSubordinateRoles:a.canManageSubordinateRoles,expiresAt:verified.expiresAtMs};
 }
 function canManage(a,t){
  if(!t||a.uid===t.uid||t.role==='OWNER')return false;
  if(a.role==='OWNER')return true;
  return a.role==='ADMIN'&&(['CLIENT','EDITOR','AUTHOR'].includes(t.role)||
   (a.canManageSubordinateRoles&&t.role==='ADMIN'&&!t.canManageSubordinateRoles));
 }
 // Internal pure exact ROLE_SET / TRUST_SET plan; no new grant based on SQL.
 function plan(payload,actor,operation,q){
  const next=normalizeAuthority(payload),a=next.accounts.find(x=>x.uid===actor.uid);
  if(actor.verified!==true||!a||a.role!==actor.role||a.blocked||!['OWNER','ADMIN'].includes(a.role))fail('AUTHORITY_ACTOR_DENIED');
  let changed=false,result;
  if(operation==='ROLE_SET'){
   if(!exact(q,['requestId','accountId','expectedRoleVersion','role','canManageSubordinateRoles'])||
      !id(q.requestId)||!id(q.accountId)||!Number.isSafeInteger(q.expectedRoleVersion)||q.expectedRoleVersion<1||
      !['CLIENT','EDITOR','ADMIN'].includes(q.role)||!bool(q.canManageSubordinateRoles)||(q.canManageSubordinateRoles&&q.role!=='ADMIN'))fail('AUTHORITY_ACTION_INVALID');
   const t=next.accounts.find(x=>x.uid===q.accountId);
   if(!t||t.role==='OWNER'||a.uid===t.uid||(a.role!=='OWNER'&&(!a.canManageSubordinateRoles||q.canManageSubordinateRoles||t.canManageSubordinateRoles)))fail('AUTHORITY_TARGET_DENIED');
   if(t.roleVersion!==q.expectedRoleVersion)fail('AUTHORITY_VERSION_CONFLICT');
   changed=t.role!==q.role||t.canManageSubordinateRoles!==q.canManageSubordinateRoles;
   const previous={accountId:t.uid,role:t.role,roleVersion:t.roleVersion,canManageSubordinateRoles:t.canManageSubordinateRoles};
   if(changed){if(!Number.isSafeInteger(t.roleVersion+1))fail('AUTHORITY_REVISION_LIMIT');t.role=q.role;t.canManageSubordinateRoles=q.canManageSubordinateRoles;t.roleVersion++;for(const l of next.links)if(l.uid===t.uid)demote(l);}
   result={requestId:q.requestId,changed,previous,account:{accountId:t.uid,role:t.role,roleVersion:t.roleVersion,canManageSubordinateRoles:t.canManageSubordinateRoles}};
  }else if(operation==='STAFF_ADMIT'){
   if(!exact(q,['uid','iid','expectedRoleVersion','expectedTrustRevision','actorUid','actorIid'])||!id(q.uid)||!id(q.iid)||q.actorUid!==actor.uid||q.actorIid!==actor.iid||
    !Number.isSafeInteger(q.expectedRoleVersion)||q.expectedRoleVersion<1||!positive(q.expectedTrustRevision))fail('AUTHORITY_ACTION_INVALID');
   const t=next.accounts.find(x=>x.uid===q.uid),d=next.installations.find(x=>x.iid===q.iid),l=next.links.find(x=>x.uid===q.uid&&x.iid===q.iid);
   if(!t||!d||!l||t.blocked||d.blocked||t.uid===a.uid||!['ADMIN','EDITOR'].includes(t.role)||
      a.role!=='OWNER'&&(!a.canManageSubordinateRoles||t.canManageSubordinateRoles)||
      d.product!=='MASTER'||d.deviceMode!=='PERSONAL'||l.product!=='MASTER'||l.deviceMode!=='PERSONAL'||l.status!=='ACTIVE')
    fail('AUTHORITY_TARGET_DENIED');
   if(t.roleVersion!==q.expectedRoleVersion||l.trustRevision!==q.expectedTrustRevision)fail('AUTHORITY_VERSION_CONFLICT');
   if(!next.links.some(x=>x.uid===a.uid&&x.iid===actor.iid&&x.status==='ACTIVE'&&effectiveLinkRole(a,x)===a.role)||
      !next.installations.some(x=>x.iid===actor.iid&&!x.blocked&&x.product==='MASTER'))fail('AUTHORITY_ACTOR_DENIED');
   changed=effectiveLinkRole(t,l)==='CLIENT';
   if(changed){l.admissionScope='STAFF';l.staffRoleVersion=t.roleVersion;l.trustRevision=inc(l.trustRevision);}
   result={changed,uid:t.uid,iid:d.iid,admissionScope:'STAFF',role:t.role,roleVersion:t.roleVersion,trustRevision:l.trustRevision};
  }else if(operation==='TRUST_SET'){
   if(!q||!['USER','LINK','INSTALLATION'].includes(q.scope)||!['BLOCK','UNBLOCK'].includes(q.action)||!rev(q.expectedVersion))fail('AUTHORITY_ACTION_INVALID');
   const keys=['scope','action','expectedVersion',...(q.scope==='USER'?['uid']:q.scope==='INSTALLATION'?['iid']:['uid','iid'])];
   if(!exact(q,keys)||keys.includes('uid')&&!id(q.uid)||keys.includes('iid')&&!id(q.iid))fail('AUTHORITY_ACTION_INVALID');
   const block=q.action==='BLOCK';let state=block?'BLOCKED':'REVOKED',version=q.expectedVersion;
   if(q.scope==='LINK'){
    const t=next.accounts.find(x=>x.uid===q.uid),l=next.links.find(x=>x.uid===q.uid&&x.iid===q.iid);
    if(!canManage(a,t)||!l)fail('AUTHORITY_TARGET_DENIED');
    if(l.trustRevision!==version)fail('AUTHORITY_VERSION_CONFLICT');
    if(!block&&l.status!=='BLOCKED')fail('AUTHORITY_STATE_CONFLICT');
    changed=l.status!==state;
    if(changed){if(l.admissionScope==='STAFF'){l.admissionScope='BASE';delete l.staffRoleVersion;}l.status=state;l.trustRevision=version=inc(version);}
   }else if(q.scope==='USER'){
    const t=next.accounts.find(x=>x.uid===q.uid);if(!canManage(a,t))fail('AUTHORITY_TARGET_DENIED');
    if(t.userGeneration!==version)fail('AUTHORITY_VERSION_CONFLICT');
    changed=t.blocked!==block;if(changed){t.blocked=block;t.userGeneration=version=inc(version);for(const l of next.links)if(l.uid===t.uid)demote(l);}
   }else{
    const d=next.installations.find(x=>x.iid===q.iid),ls=next.links.filter(x=>x.iid===q.iid);
    if(!d||q.iid===actor.iid||!ls.length||ls.some(l=>!canManage(a,next.accounts.find(x=>x.uid===l.uid))))fail('AUTHORITY_TARGET_DENIED');
    if(d.installationGeneration!==version)fail('AUTHORITY_VERSION_CONFLICT');
    changed=d.blocked!==block;if(changed){d.blocked=block;d.installationGeneration=version=inc(version);for(const l of ls)demote(l);}
   }
   result={changed,state,version};
  }else fail('AUTHORITY_ACTION_INVALID');
  if(changed)next.securityRevision=inc(next.securityRevision);
  return {changed,authority:normalizeAuthority(next),result:{...result,securityRevision:changed?next.securityRevision:null}};
 }
 return Object.freeze({normalizeAuthority,resolveMaster,plan});
}
