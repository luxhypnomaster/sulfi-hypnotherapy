// Runtime wiring only. Secrets and verified provider/evidence references are
// supplied by the existing protected executor in the private GAS properties.
// No public configuration setter and no request-controlled credentials.
import {providerReadPermissions} from './passive-gas-runtime.mjs';
const fail=code=>{throw Error(code);};
const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,256}$/.test(x);
const sha=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const git=x=>typeof x==='string'&&/^[a-f0-9]{40}$/.test(x);
const gen=x=>typeof x==='string'&&/^(0|[1-9][0-9]{0,19})$/.test(x);
const uuid7=x=>uuid(x)&&x[14]==='7'&&/[89ab]/.test(x[19]);
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x);
const exact=(v,k)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.prototype.hasOwnProperty.call(v,x));
const documentId='1CoUcj9w8ckWN7CvphAKUH0Zi-PTUhk7G7zoyQuH0jN4',parentId='0ABrLaZRM6rT6Uk9PVA';
const backupFolderId='1WwvrZWNmldIB6zQG67cVxdxH4B-_-_gc';
const scriptId='1810esAOGDfsUf6EYdT9y7uY5_v0dzBmb5YSfwPZkxtZJsKw_ByEre0Vc';
// The existing deploy approval pins this typed, non-secret plan by digest.
// No arbitrary property names, owner identity, or credentials in the plan.
const profileKey='gas7.mvp.profile.v1',bootstrapKey='gas7.mvp.bootstrap.v1',seedKey='gas7.mvp.nonceSeed.v1';
const provisionedKey=(sourceSha,mode)=>'gas7.mvp.provisioned.'+sourceSha+(mode==='MVP_OWNER_ONLY'?'.owner-only':'');
const seed=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(v);
const token=v=>typeof v==='string'&&/^nrz_[A-Za-z0-9]{32}$/.test(v);
const shortId=x=>id(x)&&x.length<=128&&!['constructor','prototype','__proto__'].includes(x);
const safeText=x=>typeof x==='string'&&x.length>0&&x.length<=512&&!/[\u0000-\u0020\u007f]/.test(x)&&!token(x);
const canonical=v=>JSON.stringify(sort(v));
function sort(v){if(Array.isArray(v))return v.map(sort);if(v&&typeof v==='object')return Object.fromEntries(Object.keys(v).sort().map(k=>[k,sort(v[k])]));return v;}
function same(a,b){return canonical(a)===canonical(b);}
function metadata(m,p,kind){
 if(m===null)return;
 if(!exact(m,['projectId','environmentId','permissions','credentialSha256','evidenceRef','validUntil'])||
   m.projectId!==p.projectId||m.environmentId!==p.environmentId||!sha(m.credentialSha256)||!shortId(m.evidenceRef)||
   !Number.isSafeInteger(m.validUntil)||m.validUntil<=0||!Array.isArray(m.permissions)||
   new Set(m.permissions).size!==m.permissions.length||
   !(kind==='read'?providerReadPermissions(m.permissions):
     m.permissions.every(x=>['projects.read','deployments.read','deployments.write'].includes(x))&&m.permissions.includes('deployments.write')))fail('GAS7_PROVISION_PROVIDER_METADATA');
}
export function deriveGas7Provisioning(plan,config,sourceSha){
 if(!git(sourceSha)||config?.fullSourceVerified!==true||!shortId(config.ownerSubject)||
   !safeText(config.ownerEmail)||!/^[\w-]+\.apps\.googleusercontent\.com$/.test(config.ciAudience??'')||
   !/^[\w-]+\.apps\.googleusercontent\.com$/.test(config.androidWebAudience??'')||
   !exact(plan,['ownerUid','genesisOperationId','verificationRef','profile','providerRead','providerWrite'])||
   ![plan.ownerUid,plan.genesisOperationId,plan.verificationRef].every(shortId))fail('GAS7_PROVISION_PLAN_INVALID');
 const p=plan.profile,a=p?.authority,v=p?.provider;
 const ownerOnly=p?.mode==='MVP_OWNER_ONLY';
 if(ownerOnly){
  // Exact account-only profile: no invented P22 identity, provider or grant.
  if(!exact(p,['mode','authority','googleAudience','targetRef'])||
    p.googleAudience!==config.androidWebAudience||!shortId(p.targetRef)||
    !exact(a,['documentId','parentId','ownerPermissionId','readerPermissionId','scope','epoch','ownerSubject'])||
    a.documentId!==documentId||a.parentId!==parentId||a.ownerSubject!==config.ownerSubject||
    ![a.ownerPermissionId,a.scope,a.epoch].every(shortId)||a.readerPermissionId!==null||
    plan.providerRead!==null||plan.providerWrite!==null)fail('GAS7_PROVISION_PROFILE_INVALID');
 }else if(!exact(p,['mode','authority','r1Environment','r1Audience','googleAudience','serverId','environment','targetRef','environmentId','effectMachineSubject','effectMachineAudience','provider'])||
   p.mode!=='MVP_MANUAL'||p.googleAudience!==config.androidWebAudience||
   ![p.r1Environment,p.r1Audience,p.serverId,p.environment,p.targetRef,p.effectMachineSubject].every(shortId)||
   !safeText(p.effectMachineAudience)||p.effectMachineSubject===config.ownerSubject||
   !exact(a,['documentId','parentId','ownerPermissionId','readerPermissionId','scope','epoch','ownerSubject'])||
   a.documentId!==documentId||a.parentId!==parentId||a.ownerSubject!==config.ownerSubject||
   ![a.ownerPermissionId,a.scope,a.epoch].every(shortId)||
   !(a.readerPermissionId===null||shortId(a.readerPermissionId))||a.readerPermissionId===a.ownerPermissionId||
   !exact(v,['projectId','environmentId','serviceId','sourceId','branch','sourceRef','gitUrl','rootDirectory','approvedCommitSha','recoveryReleaseId','recoveryDeploymentId','recoveryCommitSha','recoveryDigestAlgorithm','recoveryDigest'])||
   ![v.projectId,v.environmentId,v.serviceId,v.sourceId].every(uuid)||v.environmentId!==p.environmentId||
   !['deploy/task26-hobby-context','release/protocol22'].includes(v.branch)||
   ![v.branch,'refs/heads/'+v.branch].includes(v.sourceRef)||
   !['https://github.com/luxhypnomaster/sulfi-hypnotherapy','https://github.com/luxhypnomaster/sulfi-hypnotherapy.git'].includes(v.gitUrl)||
   typeof v.rootDirectory!=='string'||v.rootDirectory.length>256||!/^[A-Za-z0-9_./-]*$/.test(v.rootDirectory)||
   !git(v.approvedCommitSha)||
   !([v.recoveryReleaseId,v.recoveryDeploymentId,v.recoveryCommitSha,v.recoveryDigestAlgorithm,v.recoveryDigest].every(x=>x===null)||
      uuid(v.recoveryReleaseId)&&uuid(v.recoveryDeploymentId)&&git(v.recoveryCommitSha)&&
      ['SHA256','BLAKE3'].includes(v.recoveryDigestAlgorithm)&&sha(v.recoveryDigest)))fail('GAS7_PROVISION_PROFILE_INVALID');
 metadata(plan.providerRead,v,'read');metadata(plan.providerWrite,v,'write');
 if(plan.providerWrite!==null&&(plan.providerRead===null||
   plan.providerRead.credentialSha256===plan.providerWrite.credentialSha256))fail('GAS7_PROVISION_PROVIDER_METADATA');
 const record={version:1,state:'ACTIVE',scope:a.scope,epoch:a.epoch,sequence:1,previous:'0'.repeat(64),
   operationId:plan.genesisOperationId,authority:{schemaVersion:1,securityRevision:'0',accounts:[{
     uid:plan.ownerUid,issuer:'https://accounts.google.com',subject:config.ownerSubject,role:'OWNER',
     roleVersion:1,canManageSubordinateRoles:false,blocked:false,userGeneration:'1'}],installations:[],links:[]}};
 return {profile:{version:1,sourceSha,profile:p,providerRead:plan.providerRead,providerWrite:plan.providerWrite},record};
}
// Internal existing system.initialize handler. Caller has authenticated the
// CI OWNER, and the same approved source pins the plan digest. Only missing
// fields are filled, never a generic property setter or registry mutation.
export function provisionGas7({storePort,sourceSha,initialConfig,parameters,inspectRegistry,clock=()=>Date.now()}){
 const q=parameters,c=initialConfig;
 const inspect=q?.phase==='inspect',apply=q?.phase==='apply';
 if(!(inspect&&exact(q,['phase','plan'])||apply&&exact(q,['phase','plan','nonceSeed','providerReadKey','providerWriteKey']))||
   !sha(c?.gas7ProvisioningDigest)||c.sourceSha!==sourceSha||
   storePort.sha256(JSON.stringify(q.plan))!==c.gas7ProvisioningDigest||
   typeof inspectRegistry!=='function')fail('GAS7_PROVISION_PLAN_DENIED');
 const plan=q.plan,derived=deriveGas7Provisioning(plan,c,sourceSha);
 return storePort.withLock(()=>{
  const get=storePort.get,set=storePort.set;
  const parse=k=>{const raw=get(k);if(raw===null)return null;try{return JSON.parse(raw);}catch{fail('GAS7_PROVISION_STATE_INVALID');}};
  const old=parse(profileKey),next=derived.profile,mode=next.profile.mode;
  const ownerOnly=mode==='MVP_OWNER_ONLY',sealKey=provisionedKey(sourceSha,mode);
  const upgrading=old?.profile?.mode==='MVP_OWNER_ONLY'&&!ownerOnly;
  const ownerOrigin=old!==null&&git(old.sourceSha)&&sha(get(provisionedKey(old.sourceSha,'MVP_OWNER_ONLY')));
  if(ownerOnly&&get(provisionedKey(sourceSha,'MVP_MANUAL'))!==null)fail('GAS7_PROVISION_EXISTING_CONFLICT');
  const oldSeal=get(sealKey);
  if(oldSeal!==null&&oldSeal!==c.gas7ProvisioningDigest)fail('GAS7_PROVISION_EXISTING_CONFLICT');
  const legacy={ALCHEMIST_OWNER_SUB:c.ownerSubject,ALCHEMIST_OWNER_EMAIL:c.ownerEmail,
   ALCHEMIST_PROJECT_FOLDER_ID:c.projectFolderId,ALCHEMIST_GOOGLE_AUDIENCES:JSON.stringify([c.androidWebAudience]),
   ALCHEMIST_GOOGLE_WEB_CLIENT_ID:c.androidWebAudience};
  const writes=new Map();
  function missing(k,value){const prior=get(k);if(prior===null)writes.set(k,value);else if(prior!==value)fail('GAS7_PROVISION_EXISTING_CONFLICT');}
  for(const [k,v] of Object.entries(legacy))missing(k,v);
  // Preserve the legacy GAS6 source marker (including on rollback).
  if(get('ALCHEMIST_SOURCE_SHA')===null)writes.set('ALCHEMIST_SOURCE_SHA',sourceSha);
  else if(!git(get('ALCHEMIST_SOURCE_SHA')))fail('GAS7_PROVISION_EXISTING_CONFLICT');
  if(old!==null){
   if(!exact(old,['version','sourceSha','profile','providerRead','providerWrite'])||old.version!==1||!git(old.sourceSha))
    fail('GAS7_PROVISION_EXISTING_CONFLICT');
   // One explicitly allowed monotonic ACL addition, verified below against
   // the actual Docs permissions. All other established target/identity
   // fields and existing credential metadata remain immutable.
   const before=old.profile,after=next.profile;
   if(!before?.authority||ownerOnly&&before.mode!=='MVP_OWNER_ONLY'||
      before.mode==='MVP_OWNER_ONLY'&&!ownerOrigin&&old.sourceSha!==sourceSha)
    fail('GAS7_PROVISION_EXISTING_CONFLICT');
   if(upgrading){
    if(!ownerOrigin||before.googleAudience!==after.googleAudience||before.targetRef!==after.targetRef||
       after.authority.readerPermissionId===null||
       !same(before.authority,{...after.authority,readerPermissionId:null})||
       old.providerRead!==null||old.providerWrite!==null)fail('GAS7_PROVISION_EXISTING_CONFLICT');
   }else{
    // Preserve the full-profile path and its monotonic reader addition.
    if(after.authority.readerPermissionId===null&&before.authority.readerPermissionId!==null)
     after.authority.readerPermissionId=before.authority.readerPermissionId;
    const expected={...before,authority:{...before.authority,readerPermissionId:
       before.authority.readerPermissionId??after.authority.readerPermissionId}};
    if(!same(expected,after))fail('GAS7_PROVISION_EXISTING_CONFLICT');
   }
   next.sourceSha=old.sourceSha; // provenance, not a per-version mutable lock
   for(const kind of ['providerRead','providerWrite']){
    if(old[kind]!==null){
     if(next[kind]!==null&&!same(old[kind],next[kind]))fail('GAS7_PROVISION_EXISTING_CONFLICT');
     next[kind]=old[kind];
    }
   }
  }
  const registry=inspectRegistry(next.profile.authority);
  if(!['UNINITIALIZED','ACTIVE'].includes(registry?.state))fail('GAS7_PROVISION_REGISTRY_UNKNOWN');
  if(registry.state==='ACTIVE'){
   const owners=registry.record.authority.accounts.filter(x=>x.role==='OWNER');
   if(owners.length!==1||owners[0].uid!==plan.ownerUid||owners[0].subject!==c.ownerSubject||
     old===null)fail('GAS7_PROVISION_EXISTING_CONFLICT');
  }
  const pin=parse(bootstrapKey),authority=next.profile.authority;
  const want={version:1,sourceSha:next.sourceSha,documentId,scope:authority.scope,epoch:authority.epoch,ownerSubject:c.ownerSubject,
    recordDigest:storePort.sha256(JSON.stringify(derived.record)),verificationRef:plan.verificationRef};
  if((upgrading||!ownerOnly&&ownerOrigin)&&registry.state!=='ACTIVE')fail('GAS7_PROVISION_GENESIS_REQUIRED');
  if(registry.state==='UNINITIALIZED'){
   if(pin!==null&&!same(pin,want))fail('GAS7_PROVISION_EXISTING_CONFLICT');
   if(pin===null)writes.set(bootstrapKey,JSON.stringify(want));
  }else if(ownerOnly||ownerOrigin){
   if(!same(pin,want))fail('GAS7_PROVISION_EXISTING_CONFLICT');
  }
  if(ownerOnly||upgrading){
   if(registry.state==='ACTIVE'&&!same(registry.record,derived.record))fail('GAS7_PROVISION_EXISTING_CONFLICT');
   const virgin={version:1,scope:authority.scope,epoch:authority.epoch,targetRef:next.profile.targetRef,
    active:null,last:null,startup:null,startupLast:null};
   const actual=parse('gas7.iam.effect.v1');
   const {startup,startupLast,...legacyVirgin}=virgin;
   if(actual===null?registry.state==='ACTIVE':!same(actual,virgin)&&!same(actual,legacyVirgin))
    fail('GAS7_PROVISION_EFFECT_NOT_VIRGIN');
  }
  const priorSeed=get(seedKey),nonceMissing=priorSeed===null;
  if(!nonceMissing&&!seed(priorSeed)||nonceMissing&&(registry.state!=='UNINITIALIZED'||
      get('gas7.iam.masterChallenges.v1')!==null||get('gas7.iam.enrollmentOffers.v1')!==null))
    fail('GAS7_PROVISION_NONCE_STATE');
  if(nonceMissing&&apply){if(!seed(q.nonceSeed))fail('GAS7_PROVISION_NONCE_REQUIRED');writes.set(seedKey,q.nonceSeed);}
  else if(apply&&q.nonceSeed!==null&&!seed(q.nonceSeed))fail('GAS7_PROVISION_NONCE_STATE');
  const present={};
  for(const [kind,m,provided] of [['read',next.providerRead,q.providerReadKey],['write',next.providerWrite,q.providerWriteKey]]){
   const key='gas7.mvp.provider.'+kind+'.v1',prior=get(key);
   metadata(m,next.profile.provider,kind);
   if(m===null){if(prior!==null||apply&&provided!==null)fail('GAS7_PROVISION_EXISTING_CONFLICT');present[kind]=false;continue;}
   if(prior!==null&&(!token(prior)||storePort.sha256(prior)!==m.credentialSha256)||
      apply&&provided!==null&&(!token(provided)||storePort.sha256(provided)!==m.credentialSha256||prior!==null&&provided!==prior))
     fail('GAS7_PROVISION_PROVIDER_KEY_CONFLICT');
   if(prior===null&&m.validUntil<=clock())fail('GAS7_PROVISION_PROVIDER_METADATA');
   if(apply&&prior===null){if(!token(provided))fail('GAS7_PROVISION_PROVIDER_KEY_REQUIRED');writes.set(key,provided);}
   present[kind]=prior!==null||apply;
  }
  if(next.providerWrite!==null&&(next.providerRead===null||
     next.providerRead.credentialSha256===next.providerWrite.credentialSha256))fail('GAS7_PROVISION_PROVIDER_METADATA');
  if(old===null||!same(old,next))writes.set(profileKey,JSON.stringify(next));
  // Profile and per-approved-source completion marker last. This keeps
  // new runtime closed on partial setup while retaining prior version
  // markers, source provenance and secrets for rollback.
  if(oldSeal===null)writes.set(sealKey,c.gas7ProvisioningDigest);
  if(apply)for(const [k,v] of writes){set(k,v);if(get(k)!==v)fail('GAS7_PROVISION_READBACK_UNKNOWN');}
  return {state:apply?'CONFIGURED':'INSPECTED',sourceSha,commissioningMode:mode,registryState:registry.state,
    sourceConfigured:apply||oldSeal!==null,complete:apply||writes.size===0,
    nonceMissing:apply?false:nonceMissing,providerReadPresent:present.read,providerWritePresent:present.write,
    profilePresent:apply||old!==null,bootstrapPresent:apply&&registry.state==='UNINITIALIZED'||pin!==null};
 });
}
export function createGas7PrivateBindings({storePort,ScriptApp,Drive,sourceSha,verifyMachineIdentity,initialConfig,primitives,clock=()=>Date.now()}){
 if(ScriptApp.getScriptId()!==scriptId||typeof sourceSha!=='string'||!/^[a-f0-9]{40}$/.test(sourceSha)||typeof verifyMachineIdentity!=='function'||
   [storePort?.get,storePort?.sha256,primitives?.verifyKey].some(f=>typeof f!=='function'))fail('GAS7_BINDING_REQUIRED');
 function property(name){const raw=storePort.get(name);if(raw===null)return null;try{return JSON.parse(raw);}catch{fail('GAS7_PRIVATE_CONFIG_INVALID');}}
 const c=property('gas7.mvp.profile.v1'),p=c?.profile,a=p?.authority,ownerOnly=p?.mode==='MVP_OWNER_ONLY';
 const owner=storePort.get('ALCHEMIST_OWNER_SUB'),aud=storePort.get('ALCHEMIST_GOOGLE_WEB_CLIENT_ID');
 // Legacy packages retain exact original source binding. New packages
 // require their own completed authenticated initialization marker, rather
 // than overwriting the profile sourceSha needed by the previous version.
 const approvedSource=initialConfig?.gas7ProvisioningDigest===undefined?!ownerOnly&&c?.sourceSha===sourceSha:
   initialConfig.sourceSha===sourceSha&&sha(initialConfig.gas7ProvisioningDigest)&&
   storePort.get(provisionedKey(sourceSha,p?.mode))===initialConfig.gas7ProvisioningDigest;
 if(!exact(c,['version','sourceSha','profile','providerRead','providerWrite'])||c.version!==1||!git(c.sourceSha)||!approvedSource||
    !id(owner)||a?.ownerSubject!==owner||!aud||p.googleAudience!==aud||
    a.documentId!==documentId||a.parentId!==parentId||!id(a.ownerPermissionId)||
    !(a.readerPermissionId===null||id(a.readerPermissionId))||a.readerPermissionId===a.ownerPermissionId||
    ![a.scope,a.epoch,p.targetRef].every(id))fail('GAS7_BINDING_REQUIRED');
 if(ownerOnly){
  if(!exact(p,['mode','authority','googleAudience','targetRef'])||
    !exact(a,['documentId','parentId','ownerPermissionId','readerPermissionId','scope','epoch','ownerSubject'])||
    a.readerPermissionId!==null||c.providerRead!==null||c.providerWrite!==null||
    storePort.get('gas7.mvp.provider.read.v1')!==null||storePort.get('gas7.mvp.provider.write.v1')!==null||
    !seed(storePort.get(seedKey)))fail('GAS7_BINDING_REQUIRED');
  return Object.freeze({sourceSha,profile:p,admitBootstrap});
 }
 if(p.mode!=='MVP_MANUAL'||![p.r1Environment,p.r1Audience,p.serverId,p.environment,p.effectMachineSubject].every(id)||
    typeof p.effectMachineAudience!=='string'||!p.effectMachineAudience||p.effectMachineSubject===owner||
    !uuid(p.environmentId)||p.provider?.environmentId!==p.environmentId||!uuid(p.provider?.projectId)||
    !uuid(p.provider?.serviceId)||!uuid(p.provider?.sourceId))fail('GAS7_BINDING_REQUIRED');
 function providerKey(kind){
  const m=kind==='read'?c.providerRead:c.providerWrite;
  if(!m)return null;
  const token=storePort.get('gas7.mvp.provider.'+kind+'.v1');
  if(!exact(m,['projectId','environmentId','permissions','credentialSha256','evidenceRef','validUntil'])||
    m.projectId!==p.provider.projectId||m.environmentId!==p.environmentId||
    !id(m.evidenceRef)||!Number.isSafeInteger(m.validUntil)||m.validUntil<=clock()||
    typeof token!=='string'||!/^nrz_[A-Za-z0-9]{32}$/.test(token)||!sha(m.credentialSha256)||
    storePort.sha256(token)!==m.credentialSha256||!Array.isArray(m.permissions)||
    new Set(m.permissions).size!==m.permissions.length)return null;
  if(!(kind==='read'?providerReadPermissions(m.permissions):
    m.permissions.every(x=>['deployments.read','projects.read','deployments.write'].includes(x))&&m.permissions.includes('deployments.write')))return null;
  if(kind==='write'&&(token===storePort.get('gas7.mvp.provider.read.v1')||!providerKey('read')))return null;
  return {token,permissions:[...m.permissions]};
 }
 function readProviderCredential(){return providerKey('read');}
 function admitProviderRead({environmentId,targetRef,credential,noWake}){
  const k=providerKey('read');
  // The protected evidenceRef must name actual provider key metadata.
  // Read only the pinned existing serving endpoint; no no-wake boolean supplied by client.
  return !!k&&environmentId===p.environmentId&&targetRef===p.targetRef&&noWake===true&&
    credential?.token===k.token&&JSON.stringify(credential.permissions)===JSON.stringify(k.permissions);
 }
 function admitBootstrap(record,proof){
  // A full profile reached through OWNER-only commissioning cannot ever
  // authorize another genesis, even if the registry is unexpectedly empty.
  if(!ownerOnly&&sha(storePort.get(provisionedKey(c.sourceSha,'MVP_OWNER_ONLY'))))return false;
  const pin=property('gas7.mvp.bootstrap.v1');
  if(!exact(pin,['version','sourceSha','documentId','scope','epoch','ownerSubject','recordDigest','verificationRef'])||
    pin.version!==1||pin.sourceSha!==c.sourceSha||pin.documentId!==documentId||pin.scope!==a.scope||pin.epoch!==a.epoch||
    pin.ownerSubject!==owner||!sha(pin.recordDigest)||!id(pin.verificationRef)||
    storePort.sha256(JSON.stringify(record))!==pin.recordDigest||
    !initialConfig||initialConfig.ownerSubject!==owner||!initialConfig.ciAudience||
    !exact(proof,['credential'])||verifyMachineIdentity(proof.credential,owner,initialConfig.ciAudience)!==owner)return false;
  // Genesis is the preconfigured Google account, not a device grant.
  // Existing protected owner token, exact record pin and Drive ACL remain
  // mandatory. Device authority starts empty; no client-supplied OWNER.
  const x=record.authority,o=x.accounts[0];
  if(x.accounts.length!==1||o.issuer!=='https://accounts.google.com'||o.subject!==owner||
    o.role!=='OWNER'||o.blocked||o.canManageSubordinateRoles||o.roleVersion!==1||
    o.userGeneration!=='1'||x.securityRevision!=='0'||x.installations.length||x.links.length)return false;
  return true;
 }
 function readVerifiedBackupStatus({targetRef,now,receipt=null}){
  // Only private callers may supply a proposed receipt for validation under
  // an exact authenticated backup claim. No generic property setter.
  const b=receipt??property('gas7.mvp.backupReceipt.v1'),r=b?.reference;
  if(!exact(b,['version','targetRef','scope','epoch','folderId','backupId','reference','ledgerRef','readbackRef','rollbackRef','observedAt','validUntil'])||
    b.version!==1||targetRef!==p.targetRef||b.targetRef!==targetRef||b.scope!==a.scope||b.epoch!==a.epoch||b.folderId!==backupFolderId||
    typeof b.backupId!=='string'||!/^backup-[a-f0-9]{64}$/.test(b.backupId)||
    !exact(r,['id','sha256','bytes','manifestHash'])||!id(r.id)||!sha(r.sha256)||!sha(r.manifestHash)||!Number.isSafeInteger(r.bytes)||r.bytes<1||r.bytes>67108864||
    ![b.ledgerRef,b.readbackRef,b.rollbackRef].every(id)||!Number.isSafeInteger(b.observedAt)||
    !Number.isSafeInteger(b.validUntil)||b.observedAt>now||b.validUntil<=now)return null;
  // Read back current private archive and parent metadata without contacting P22.
  const fields='id,mimeType,parents,trashed,ownedByMe,shared,owners(permissionId),sha256Checksum,size';
  const f=Drive.Files.get(backupFolderId,{fields}),o=Drive.Files.get(r.id,{fields});
  const priv=v=>v?.trashed===false&&v.ownedByMe===true&&v.shared===false&&
    v.owners?.length===1&&v.owners[0].permissionId===a.ownerPermissionId;
  if(!priv(f)||f.id!==backupFolderId||f.mimeType!=='application/vnd.google-apps.folder'||f.parents?.length!==1||f.parents[0]!==parentId||
    !priv(o)||o.id!==r.id||o.parents?.length!==1||o.parents[0]!==backupFolderId||
    o.sha256Checksum!==r.sha256||String(o.size)!==String(r.bytes))return null;
  return {targetRef,verified:true,state:'PASS',observedAt:b.observedAt,validUntil:b.validUntil};
 }
 // The same protected admission slot has a draft form: authorized release
 // promotion/cutover/rollback/exclusive delivery evidence is supplied by the
 // existing privileged operator. Only the exact three capture-derived fields
 // are null. A draft NEVER permits a provider POST.
 const admissionKey='gas7.mvp.deployAdmission.v1',backupKey='gas7.mvp.backupReceipt.v1';
 const greenfieldKey='gas7.mvp.greenfieldDelivery.v1';
 function virginAuthority(current){
  const a=current?.record?.authority,o=a?.accounts?.[0];
  return current?.record?.sequence===1&&current.record.previous==='0'.repeat(64)&&
   a?.securityRevision==='0'&&a.accounts.length===1&&o.role==='OWNER'&&o.subject===owner&&
   !o.blocked&&!a.installations.length&&!a.links.length;
 }
 function installedMarker(){
  const v=property(greenfieldKey);
  if(v===null)return null;
  if(!exact(v,['version','targetRef','scope','epoch','operationId','commitSha','authorityDigest','deliveryEvidenceRef','installationAuthorizationRef','database','startupOperationId','startupReceiptId'])||
   v.version!==1||v.targetRef!==p.targetRef||v.scope!==a.scope||v.epoch!==a.epoch||
   !id(v.operationId)||!git(v.commitSha)||!sha(v.authorityDigest)||![v.deliveryEvidenceRef,v.installationAuthorizationRef,v.database,v.startupOperationId].every(id)||v.startupReceiptId!==v.startupOperationId)
    fail('GREENFIELD_DELIVERY_STATE');
  return v;
 }
 function assertGreenfieldInstalled(){if(!installedMarker())fail('GREENFIELD_DELIVERY_REQUIRED');return true;}
 // Read-only, from the existing protected installation marker. The operation
 // ID is deterministic from the single authorized installation, never a new
 // caller-selected permission. The runtime additionally checks settlement.
 function readGreenfieldActivation(current){
  const m=installedMarker();
  if(!m||!virginAuthority(current)||m.authorityDigest!==current.digest)return null;
  const initializeOperationId='initialize-'+storePort.sha256(canonical(m));
  if([m.operationId,m.startupOperationId].includes(initializeOperationId))fail('GREENFIELD_DELIVERY_STATE');
  return {...m,initializeOperationId};
 }
 function markGreenfieldDelivery(pin,startup){
  if(pin.deliveryMode!=='GREENFIELD_AUTO'||startup?.parentOperationId!==pin.operationId||
   startup.claim?.operationId!==pin.startupOperationId||startup.claim?.binding!=='startup'||
   startup.claim?.floor?.digest!==pin.authorityDigest||startup.outcome!=='SETTLED'||startup.receiptId!==pin.startupOperationId)
    fail('GREENFIELD_DELIVERY_STATE');
  const next={version:1,targetRef:p.targetRef,scope:a.scope,epoch:a.epoch,operationId:pin.operationId,commitSha:pin.commitSha,
   authorityDigest:pin.authorityDigest,deliveryEvidenceRef:pin.deliveryEvidenceRef,
   installationAuthorizationRef:pin.installationAuthorizationRef,database:pin.database,startupOperationId:pin.startupOperationId,startupReceiptId:startup.receiptId};
  const prior=installedMarker();
  if(prior){if(!same(prior,next))fail('GREENFIELD_DELIVERY_STATE');return true;}
  const raw=JSON.stringify(next);storePort.set(greenfieldKey,raw);
  if(storePort.get(greenfieldKey)!==raw)fail('GREENFIELD_DELIVERY_UNKNOWN');
  return true;
 }
 function nativeDraft(current){
  const v=property(admissionKey),old=v?.previous;
  if(!exact(v,['version','sourceSha','targetRef','scope','epoch','operationId','commitSha','authorityDigest','previous','backupReceiptDigest','drainEvidenceRef','deliveryEvidenceRef','deliveryMode','releaseRef','promotionEvidenceRef','cutoverEvidenceRef','rollbackEvidenceRef','validUntil'])||
   v.version!==1||v.sourceSha!==sourceSha||v.targetRef!==p.targetRef||v.scope!==a.scope||v.epoch!==a.epoch||
   !['MASTER_NATIVE','ONREZA_AUTO'].includes(v.deliveryMode)||v.releaseRef!=='refs/heads/release/protocol22'||
   p.provider.branch!=='release/protocol22'||!['release/protocol22','refs/heads/release/protocol22'].includes(p.provider.sourceRef)||
   !uuid7(v.operationId)||!git(v.commitSha)||!exact(old,['deploymentId','releaseId','generation','commitSha'])||
   !uuid(old.deploymentId)||!uuid(old.releaseId)||!gen(old.generation)||!git(old.commitSha)||v.commitSha===old.commitSha||
   ![v.deliveryEvidenceRef,v.promotionEvidenceRef,v.cutoverEvidenceRef,v.rollbackEvidenceRef].every(id)||
   !Number.isSafeInteger(v.validUntil)||v.validUntil<=clock()||
   !providerKey('read')||v.deliveryMode==='MASTER_NATIVE'&&!providerKey('write')||
   !(v.authorityDigest===null&&v.backupReceiptDigest===null&&v.drainEvidenceRef===null||
     sha(v.authorityDigest)&&sha(v.backupReceiptDigest)&&id(v.drainEvidenceRef)))fail('UPDATE_PREPARATION_REQUIRED');
  if(v.authorityDigest!==null&&v.authorityDigest!==current.digest)fail('UPDATE_ADMISSION_REQUIRED');
  return v;
 }
 function nativePreparation(current){
  const v=nativeDraft(current);
  if(v.backupReceiptDigest!==null&&(storePort.sha256(storePort.get(backupKey)??'')!==v.backupReceiptDigest||
   readVerifiedBackupStatus({targetRef:p.targetRef,now:clock()})?.state!=='PASS'))fail('DEPLOY_BACKUP_REQUIRED');
  return {pin:v,state:v.backupReceiptDigest===null?'NEEDS_ARCHIVE':'PREPARED'};
 }
 function exactPreparation(v){return {operationId:v.operationId,commitSha:v.commitSha,previous:v.previous,validUntil:v.validUntil,deliveryMode:v.deliveryMode};}
 function commitNativePreparation({current,claim,operationId,commitSha,evidence}){
  const v=nativeDraft(current);
  if(v.backupReceiptDigest!==null||v.operationId!==operationId||v.commitSha!==commitSha||
   !exact(evidence,['backupId','reference','ledgerRef','readbackRef','observedAt','claimDigest'])||
   !sha(evidence.ledgerRef)||!sha(evidence.readbackRef)||!sha(evidence.claimDigest)||
   evidence.claimDigest!==storePort.sha256(JSON.stringify(claim))||
   !Number.isSafeInteger(evidence.observedAt)||evidence.observedAt>clock()||clock()-evidence.observedAt>300000)
   fail('UPDATE_ARCHIVE_EVIDENCE_REQUIRED');
  const b={version:1,targetRef:p.targetRef,scope:a.scope,epoch:a.epoch,folderId:backupFolderId,
   backupId:evidence.backupId,reference:evidence.reference,ledgerRef:evidence.ledgerRef,readbackRef:evidence.readbackRef,
   rollbackRef:v.rollbackEvidenceRef,observedAt:evidence.observedAt,validUntil:v.validUntil};
  if(readVerifiedBackupStatus({targetRef:p.targetRef,now:clock(),receipt:b})?.state!=='PASS')fail('DEPLOY_BACKUP_REQUIRED');
  const raw=JSON.stringify(b),next={...v,authorityDigest:current.digest,backupReceiptDigest:storePort.sha256(raw),drainEvidenceRef:evidence.claimDigest};
  // Existing authority lock covers both writes and the still-active P22
  // preparation claim. Partial/unknown write never permits deployment.
  storePort.set(backupKey,raw);
  if(storePort.get(backupKey)!==raw)fail('UPDATE_PREPARATION_WRITE_UNKNOWN');
  const encoded=JSON.stringify(next);storePort.set(admissionKey,encoded);
  if(storePort.get(admissionKey)!==encoded)fail('UPDATE_PREPARATION_WRITE_UNKNOWN');
  return {...exactPreparation(next),state:'PREPARED',backupReceiptDigest:next.backupReceiptDigest};
 }
 function readNativePreparationReceipt(current,claim,operationId,commitSha){
  const v=nativeDraft(current);
  if(v.operationId!==operationId||v.commitSha!==commitSha||v.drainEvidenceRef!==storePort.sha256(JSON.stringify(claim))||
   !sha(v.backupReceiptDigest)||storePort.sha256(storePort.get(backupKey)??'')!==v.backupReceiptDigest||
   readVerifiedBackupStatus({targetRef:p.targetRef,now:clock()})?.state!=='PASS')fail('UPDATE_PREPARATION_WRITE_UNKNOWN');
  return {...exactPreparation(v),state:'PREPARED',backupReceiptDigest:v.backupReceiptDigest};
 }
 function assertReleaseWritesAllowed(){
  const v=property(admissionKey);
  // A published unexpired native admission is the existing durable
  // quiescence pin. All R1 writers remain fenced from archive through claim.
  // Expiry invalidates the unused admission, never an active effect.
  if((['MASTER_NATIVE','ONREZA_AUTO'].includes(v?.deliveryMode)&&sha(v.backupReceiptDigest)||
      v?.deliveryMode==='GREENFIELD_AUTO'&&sha(v.authorityDigest))&&
   (!Number.isSafeInteger(v.validUntil)||v.validUntil>clock()))fail('COMMON_EFFECT_BUSY');
  return true;
 }
 function retireNativePreparation(operationId){
  const v=property(admissionKey);
  if(!['MASTER_NATIVE','ONREZA_AUTO','GREENFIELD_AUTO'].includes(v?.deliveryMode)||v.operationId!==operationId||
   (v.deliveryMode==='GREENFIELD_AUTO'?installedMarker()?.operationId!==operationId:!sha(v.backupReceiptDigest)))fail('UPDATE_ADMISSION_REQUIRED');
  if(v.validUntil<=clock())return;
  const raw=JSON.stringify({...v,validUntil:clock()-1});storePort.set(admissionKey,raw);
  if(storePort.get(admissionKey)!==raw)fail('UPDATE_PREPARATION_WRITE_UNKNOWN');
 }
 function admitStartupClaim(current,parent,operationId){
  const v=property(admissionKey);
  if(v?.deliveryMode==='GREENFIELD_AUTO'){
   if(parent?.kind==='DEPLOY'&&parent.operationId===v.operationId){
    const pin=deployPin({current,operationId:parent.operationId,binding:parent.binding,phase:'STARTUP',native:false});
    if(operationId!==pin.startupOperationId)fail('GREENFIELD_DEPLOY_ADMISSION_REQUIRED');
   }else if(operationId===v.startupOperationId)fail('GREENFIELD_DEPLOY_ADMISSION_REQUIRED');
  }
  return true;
 }
 function startupBackup(current,parent){
  if(parent?.kind==='DEPLOY'&&property(admissionKey)?.deliveryMode==='GREENFIELD_AUTO'){
   const pin=deployPin({current,operationId:parent.operationId,binding:parent.binding,phase:'STARTUP',native:false});
   return {mode:'GREENFIELD',operationId:pin.operationId,startupOperationId:pin.startupOperationId,
    database:pin.database,targetRef:pin.targetRef,installationAuthorizationRef:pin.installationAuthorizationRef};
  }
  const b=property(backupKey);
  if(readVerifiedBackupStatus({targetRef:p.targetRef,now:clock()})?.state!=='PASS')fail('DEPLOY_BACKUP_REQUIRED');
  if(parent?.kind==='DEPLOY'){
   const v=property(admissionKey);
   if(v?.operationId!==parent.operationId||v.authorityDigest!==current.digest||parent.binding!=='deploy:'+v.commitSha||
    storePort.sha256(storePort.get(backupKey)??'')!==v.backupReceiptDigest)fail('DEPLOY_BACKUP_REQUIRED');
   // MASTER_NATIVE denotes the existing native archive/ledger proof format,
   // not the provider delivery channel. ONREZA_AUTO uses the same capture.
   return {mode:['MASTER_NATIVE','ONREZA_AUTO'].includes(v.deliveryMode)?'MASTER_NATIVE':'PROTECTED',operationId:parent.operationId,receipt:b};
  }
  return {mode:'PROTECTED',operationId:null,receipt:b};
 }
 function authorizeGatewayOwner({credential,current}){
  if(!initialConfig||initialConfig.ownerSubject!==owner||!initialConfig.ciAudience||
    verifyMachineIdentity(credential,owner,initialConfig.ciAudience)!==owner)fail('DEPLOY_IDENTITY_DENIED');
  const account=current.record.authority.accounts.find(x=>x.subject===owner&&x.role==='OWNER');
  if(!account||account.blocked)fail('DEPLOY_IDENTITY_DENIED');return account;
 }
 function validateGatewayAdmission(current,credential,v){
  authorizeGatewayOwner({credential,current});
  return deployPin({current,operationId:v.operationId,binding:'deploy:'+v.commitSha,phase:'CLAIM',native:false,candidate:v});
 }
 function authorizeDeploy({credential,current,operationId,binding,phase}){
  authorizeGatewayOwner({credential,current});
  const v=deployPin({current,operationId,binding,phase,native:false});
  return {...v,principal:owner};
 }
 // The existing protected admission slot is shared. Native approval is not
 // a CI bearer and cannot be consumed by the ordinary GitHub delivery route.
 function deployPin({current,operationId,binding,phase,native,candidate}){
  const v=candidate===undefined?property('gas7.mvp.deployAdmission.v1'):candidate,old=v?.previous;
  const keys=['version','sourceSha','targetRef','scope','epoch','operationId','commitSha','authorityDigest','previous','backupReceiptDigest','drainEvidenceRef','deliveryEvidenceRef'];
  // Initial installation: real target/provider/drain evidence and explicit
  // authorization of isolated DDL, NOT a pre-install claim of virgin SQL.
  // Native first-start checks virgin state internally before mutation; the
  // exact authenticated startup settlement is required before activation.
  if(!native&&v?.deliveryMode==='GREENFIELD_AUTO'){
   const expected=[...keys,'deliveryMode','releaseRef','promotionEvidenceRef','cutoverEvidenceRef','installationAuthorizationRef','database','startupOperationId','validUntil'];
   if(!exact(v,expected)||v.version!==1||v.sourceSha!==sourceSha||v.targetRef!==p.targetRef||
    v.scope!==a.scope||v.epoch!==a.epoch||!uuid7(v.operationId)||v.operationId!==operationId||
    !git(v.commitSha)||binding!=='deploy:'+v.commitSha||v.authorityDigest!==current.digest||
    !virginAuthority(current)||v.backupReceiptDigest!==null||
    ![v.drainEvidenceRef,v.deliveryEvidenceRef,v.promotionEvidenceRef,v.cutoverEvidenceRef,v.installationAuthorizationRef,v.database,v.startupOperationId].every(id)||
    v.startupOperationId===v.operationId||
    v.releaseRef!=='refs/heads/'+p.provider.branch||!exact(old,['deploymentId','releaseId','generation','commitSha'])||
    !uuid(old.deploymentId)||!uuid(old.releaseId)||!gen(old.generation)||!git(old.commitSha)||v.commitSha===old.commitSha||
    !Number.isSafeInteger(v.validUntil)||phase==='CLAIM'&&v.validUntil<=clock()||!providerKey('read'))
     fail('GREENFIELD_DEPLOY_ADMISSION_REQUIRED');
   const marker=installedMarker();
   if(marker&&(phase==='CLAIM'||marker.operationId!==v.operationId||marker.commitSha!==v.commitSha))
    fail('GREENFIELD_ALREADY_INSTALLED');
   return v;
  }
  const auto=!native&&v?.deliveryMode==='ONREZA_AUTO';
  if(native||auto)keys.push('deliveryMode','releaseRef','promotionEvidenceRef','cutoverEvidenceRef','rollbackEvidenceRef','validUntil');
  if(!exact(v,keys)||
    v.version!==1||v.sourceSha!==sourceSha||v.targetRef!==p.targetRef||v.scope!==a.scope||v.epoch!==a.epoch||
    !id(v.operationId)||(!(native&&phase==='PREVIEW'&&operationId===null)&&v.operationId!==operationId)||
    !git(v.commitSha)||(!(native&&phase==='PREVIEW'&&binding===null)&&binding!=='deploy:'+v.commitSha)||
    !sha(v.authorityDigest)||!sha(v.backupReceiptDigest)||![v.drainEvidenceRef,v.deliveryEvidenceRef].every(id)||
    !exact(old,['deploymentId','releaseId','generation','commitSha'])||!uuid(old.deploymentId)||!uuid(old.releaseId)||
    !gen(old.generation)||!git(old.commitSha))fail('DEPLOY_ADMISSION_REQUIRED');
  if((native||auto)&&(!uuid7(v.operationId)||v.deliveryMode!==(auto?'ONREZA_AUTO':'MASTER_NATIVE')||v.releaseRef!=='refs/heads/release/protocol22'||
    p.provider.branch!=='release/protocol22'||!['release/protocol22','refs/heads/release/protocol22'].includes(p.provider.sourceRef)||
    v.commitSha===old.commitSha||![v.promotionEvidenceRef,v.cutoverEvidenceRef,v.rollbackEvidenceRef].every(id)||
    !Number.isSafeInteger(v.validUntil)||(['CLAIM','PREVIEW'].includes(phase)&&v.validUntil<=clock())))fail('UPDATE_ADMISSION_REQUIRED');
  if(native&&phase!=='SETTLEMENT'&&!providerKey('write'))fail('UPDATE_WRITE_CREDENTIAL_REQUIRED');
  if(phase==='CLAIM'||phase==='PREVIEW'){
    // Actual archive, writer drain and coordinated delivery evidence.
    // ONREZA_AUTO: protected claim before triggering Git promotion; no
    // provider POST by GAS7. MASTER_NATIVE: qualified manual fallback.
    // Neither mode grants permission to disable provider auto-deploy.
    // Protected refs must name real evidence, not inferred exclusivity.
    const raw=storePort.get('gas7.mvp.backupReceipt.v1');
    if(current.digest!==v.authorityDigest||typeof raw!=='string'||storePort.sha256(raw)!==v.backupReceiptDigest||
       readVerifiedBackupStatus({targetRef:p.targetRef,now:clock()})?.state!=='PASS')fail('DEPLOY_BACKUP_REQUIRED');
  }
  return v;
 }
 function authorizeNativeUpdate({current,owner:actor,requestId,intent,phase}){
  // INTERNAL only: caller has just verified independent MASTER action proof
  // under the authority lock. Re-derive the exact current OWNER from the registry.
  const account=current.record.authority.accounts.find(x=>x.subject===owner&&x.role==='OWNER');
  if(!account||account.blocked||actor?.role!=='OWNER'||actor.principalRef!==account.uid||
     !['PREVIEW','CLAIM','SETTLEMENT'].includes(phase))fail('DEPLOY_IDENTITY_DENIED');
  const pin=deployPin({current,operationId:requestId,binding:intent?'deploy:'+intent.commitSha:null,phase,native:true});
  if(current.digest!==pin.authorityDigest||intent&&(intent.action!=='release.update'||
    intent.expectedGeneration!==pin.previous.generation||intent.commitSha!==pin.commitSha))fail('UPDATE_ADMISSION_REQUIRED');
  return pin;
 }
 function readDeploySettlement(pin,{outcome,receiptId}){
  if(pin.deliveryMode==='GREENFIELD_AUTO'&&outcome!=='PASS')fail('GREENFIELD_DEPLOY_HOLD');
  const v=property('gas7.mvp.deploySettlement.v1'),d=v?.delivery,r=v?.rollback;
  const validDelivery=x=>exact(x,['operationId','deploymentId','releaseId','generation','commitSha'])&&
    uuid(x.operationId)&&uuid(x.deploymentId)&&uuid(x.releaseId)&&gen(x.generation)&&git(x.commitSha);
  if(!exact(v,['version','sourceSha','targetRef','operationId','outcome','receiptId','delivery','deliveryEvidenceRef','rollback','rollbackEvidenceRef'])||
    v.version!==1||v.sourceSha!==sourceSha||v.targetRef!==p.targetRef||v.operationId!==pin.operationId||
    !['PASS','FAIL'].includes(outcome)||v.outcome!==outcome||!id(receiptId)||v.receiptId!==receiptId||
    v.deliveryEvidenceRef!==pin.deliveryEvidenceRef||!validDelivery(d)||d.commitSha!==pin.commitSha||
    (outcome==='PASS'?(r!==null||v.rollbackEvidenceRef!==null):
      (!validDelivery(r)||!id(v.rollbackEvidenceRef)||r.deploymentId!==pin.previous.deploymentId||
       r.releaseId!==pin.previous.releaseId||r.commitSha!==pin.previous.commitSha)))fail('DEPLOY_SETTLEMENT_REQUIRED');
  return v;
 }
 function readLostManualReceipt({claim,job}){
  const v=property('gas7.mvp.manualReceipt.v1');
  if(!exact(v,['version','sourceSha','targetRef','requestId','jobId','fence','intentDigest','claim','providerReceipt','correlationRef'])||
    v.version!==1||v.sourceSha!==sourceSha||v.targetRef!==p.targetRef||v.requestId!==job.request.requestId||
    v.jobId!==job.id||v.fence!==job.fence||!sha(v.intentDigest)||
    v.intentDigest!==storePort.sha256(JSON.stringify(job.request.nativeIntent))||
    JSON.stringify(v.claim)!==JSON.stringify(claim)||!id(v.correlationRef)||!v.providerReceipt)return null;
  // This ref names the actual correlated provider response/operation evidence
  // from the protected executor. Caller performs independent native readback.
  return {verified:true,jobId:job.id,fence:job.fence,providerReceipt:v.providerReceipt,correlationRef:v.correlationRef};
 }
 return Object.freeze({sourceSha,profile:p,admitBootstrap,readProviderCredential,admitProviderRead,readVerifiedBackupStatus,
   authorizeDeploy,authorizeGatewayOwner,validateGatewayAdmission,authorizeNativeUpdate,readDeploySettlement,readLostManualReceipt,
   nativePreparation,exactPreparation,commitNativePreparation,readNativePreparationReceipt,assertReleaseWritesAllowed,retireNativePreparation,startupBackup,admitStartupClaim,
   assertGreenfieldInstalled,markGreenfieldDelivery,readGreenfieldActivation,manualBindings:c.providerRead&&c.providerWrite?{readManualCredential:kind=>providerKey(kind)?.token??null}:null});
}
