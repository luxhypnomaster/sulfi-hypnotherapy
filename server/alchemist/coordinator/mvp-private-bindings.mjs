// Runtime wiring only. Secrets and verified provider/evidence references are
// supplied by the existing protected executor in the private GAS properties.
// No public configuration setter and no request-controlled credentials.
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
export function createGas7PrivateBindings({storePort,ScriptApp,Drive,sourceSha,verifyMachineIdentity,initialConfig,primitives,clock=()=>Date.now()}){
 if(ScriptApp.getScriptId()!==scriptId||typeof sourceSha!=='string'||!/^[a-f0-9]{40}$/.test(sourceSha)||typeof verifyMachineIdentity!=='function'||
   [storePort?.get,storePort?.sha256,primitives?.verifyKey].some(f=>typeof f!=='function'))fail('GAS7_BINDING_REQUIRED');
 function property(name){const raw=storePort.get(name);if(raw===null)return null;try{return JSON.parse(raw);}catch{fail('GAS7_PRIVATE_CONFIG_INVALID');}}
 const c=property('gas7.mvp.profile.v1'),p=c?.profile,a=p?.authority;
 const owner=storePort.get('ALCHEMIST_OWNER_SUB'),aud=storePort.get('ALCHEMIST_GOOGLE_WEB_CLIENT_ID');
 if(!exact(c,['version','sourceSha','profile','providerRead','providerWrite'])||c.version!==1||c.sourceSha!==sourceSha||
    p?.mode!=='MVP_MANUAL'||!id(owner)||a?.ownerSubject!==owner||!aud||p.googleAudience!==aud||
    a.documentId!==documentId||a.parentId!==parentId||!id(a.ownerPermissionId)||
    !(a.readerPermissionId===null||id(a.readerPermissionId))||a.readerPermissionId===a.ownerPermissionId||
    ![a.scope,a.epoch,p.r1Environment,p.r1Audience,p.serverId,p.environment,p.targetRef,p.effectMachineSubject].every(id)||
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
  const allowed=kind==='read'?['deployments.read','projects.read']:['deployments.read','projects.read','deployments.write'];
  if(m.permissions.some(x=>!allowed.includes(x))||!m.permissions.includes(kind==='read'?'deployments.read':'deployments.write'))return null;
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
  const pin=property('gas7.mvp.bootstrap.v1');
  if(!exact(pin,['version','sourceSha','documentId','scope','epoch','ownerSubject','recordDigest','verificationRef'])||
    pin.version!==1||pin.sourceSha!==sourceSha||pin.documentId!==documentId||pin.scope!==a.scope||pin.epoch!==a.epoch||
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
  if(['MASTER_NATIVE','ONREZA_AUTO'].includes(v?.deliveryMode)&&sha(v.backupReceiptDigest)&&
   (!Number.isSafeInteger(v.validUntil)||v.validUntil>clock()))fail('COMMON_EFFECT_BUSY');
  return true;
 }
 function retireNativePreparation(operationId){
  const v=property(admissionKey);
  if(!['MASTER_NATIVE','ONREZA_AUTO'].includes(v?.deliveryMode)||v.operationId!==operationId||!sha(v.backupReceiptDigest))fail('UPDATE_ADMISSION_REQUIRED');
  if(v.validUntil<=clock())return;
  const raw=JSON.stringify({...v,validUntil:clock()-1});storePort.set(admissionKey,raw);
  if(storePort.get(admissionKey)!==raw)fail('UPDATE_PREPARATION_WRITE_UNKNOWN');
 }
 function startupBackup(current,parent){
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
 function authorizeDeploy({credential,current,operationId,binding,phase}){
  if(!initialConfig||initialConfig.ownerSubject!==owner||!initialConfig.ciAudience||
    verifyMachineIdentity(credential,owner,initialConfig.ciAudience)!==owner)fail('DEPLOY_IDENTITY_DENIED');
  const account=current.record.authority.accounts.find(x=>x.subject===owner&&x.role==='OWNER');
  if(!account||account.blocked)fail('DEPLOY_IDENTITY_DENIED');
  const v=deployPin({current,operationId,binding,phase,native:false});
  return {...v,principal:owner};
 }
 // The existing protected admission slot is shared. Native approval is not
 // a CI bearer and cannot be consumed by the ordinary GitHub delivery route.
 function deployPin({current,operationId,binding,phase,native}){
  const v=property('gas7.mvp.deployAdmission.v1'),old=v?.previous;
  const keys=['version','sourceSha','targetRef','scope','epoch','operationId','commitSha','authorityDigest','previous','backupReceiptDigest','drainEvidenceRef','deliveryEvidenceRef'];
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
   authorizeDeploy,authorizeNativeUpdate,readDeploySettlement,readLostManualReceipt,
   nativePreparation,exactPreparation,commitNativePreparation,readNativePreparationReceipt,assertReleaseWritesAllowed,retireNativePreparation,startupBackup,manualBindings:c.providerRead&&c.providerWrite?{readManualCredential:kind=>providerKey(kind)?.token??null}:null});
}
