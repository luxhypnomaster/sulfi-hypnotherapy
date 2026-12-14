import {PostgresRepository} from '../../adapters/postgres.mjs';
import {verifySchemaTarget} from '../../core/schema_profile.mjs';
import contract from './SCHEMA_CONTRACT.json' with {type:'json'};
import {createRoleDocsStore} from './special_role_docs.mjs';
import {createSpecialRoleRegister} from './special_role_register.mjs';
import {createSpecialRolePublication} from './special_role_publication.mjs';
import {readSpecialRoleSnapshot,proveUnchangedSpecialScope,reconcileQuarantinedSpecialRoles} from './special_role_sql.mjs';
import {createStrictIamHandler} from './strict_runtime.mjs';
import {BackupService} from '../../adapters/backup_service.mjs';
import {AndroidBuildPolicy} from './android_build_policy.mjs';
import {RenewableCatalogRepository,RenewableTokenCodec} from './renewable_token.mjs';
import {lockSecurityRevision} from './security_revision.mjs';
import {createGas7AuthorityReader} from './gas7_authority_reader.mjs';
import {createGas7R1Bindings} from './gas7_r1_bindings.mjs';
import {createGas7EffectClient,trackGas7Transaction,trackNormalEffect} from './gas7_effect_client.mjs';
import {createNormalPlane} from './normal_plane.mjs';
import {isOrdinaryP22Request} from './p22_application.mjs';
import {createPendingEnrollment} from './pending_enrollment.mjs';
import {assertVirginTarget,assertVirginAuthority,prepareNativeFirstStart,assertGreenfieldTriggers,greenfieldReceipt,readGreenfieldReceipt,validateFirstActivationProof,readFirstActivation,reserveFirstActivation,completeFirstActivation,continueFirstActivation} from './greenfield_target.mjs';
import {createStagingBackupConfig,createStagingMediaConfig} from '../../adapters/backup_runtime.mjs';
import {parseOwnerSubjects} from '../../adapters/google_identity.mjs';
import {secret} from '../../core/security.mjs';
import {digest} from '../../core/contracts.mjs';
const err=code=>{throw Error(code)};
const expectedTables=contract.migrations.flatMap(m=>m.tables).sort();
const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const id=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
// Controlled composition. Full schema/authority/backup proofs are trusted
// internal ports; local READY is not startup permission.
export async function assertR1Inventory(c){
 const tables=(await c.query("SELECT tablename FROM pg_tables WHERE schemaname='p22_stage26' AND left(tablename,4)='iam_' ORDER BY tablename")).rows.map(r=>r.tablename);
 const legacy=(await c.query("SELECT 1 FROM information_schema.columns WHERE table_schema='p22_stage26' AND table_name='installations' AND column_name='uid'")).rows;
 if(JSON.stringify(tables)!==JSON.stringify(expectedTables)||legacy.length)err('IAM_R1_INVENTORY_MISMATCH');
}
export function createP22IamCandidate({mode,pool,expectedDatabase,scope,epoch,document,publicKey,signRecord,
 verifyCurrent,authorizePrepare,authorizeUse,verifyArchive,verifyFullRecovery,verifyStartup,runtime,applicationConfig=null,backupConfig=null,clock=()=>Date.now()}){
 if(mode!=='CONTROLLED'||!pool||typeof pool.connect!=='function'||!id(expectedDatabase)||!id(scope)||!id(epoch)||
  !runtime||!Array.isArray(runtime.ownerSubjects)||!runtime.ownerSubjects.length||
  [signRecord,verifyCurrent,authorizePrepare,authorizeUse,verifyArchive,verifyFullRecovery,verifyStartup,clock].some(f=>typeof f!=='function'))err('IAM_P22_CANDIDATE_CONFIG');
 const policy={ownerSubjects:[...runtime.ownerSubjects]};
 const actual=new PostgresRepository(pool,{expectedDatabase,clock:runtime.clock});
 const repository={transaction:fn=>actual.transaction(async c=>{
  await verifySchemaTarget(c,expectedDatabase);return fn(c);
 })};
 const store=createRoleDocsStore({...document,scope,epoch,publicKey});
 const register=createSpecialRoleRegister({scope,epoch,publicKey,signRecord,store,verifyCurrent,authorizePrepare,
  readSql:()=>repository.transaction(c=>readSpecialRoleSnapshot(c,policy)),
  readCommitted:async()=>err('REGISTER_SQL_RECEIPT_PATH_REQUIRED'),readArchive:verifyArchive,clock});
 const publication=createSpecialRolePublication({repository,register,policy,authorizeUse});
 const strict=createStrictIamHandler({...runtime,ownerSubjects:policy.ownerSubjects,repository,rolePublication:publication,applicationConfig,enabled:true,adminEnabled:true});
 // Private backup composition; never attach the legacy backup HTTP routes.
 // Ports must be configured by the trusted isolated executor, not a request.
 let backup=null,backupCodec=null;
 if(backupConfig!==null){
  const build=new AndroidBuildPolicy(runtime.buildPolicy);
  const catalog=new RenewableCatalogRepository(repository,{ownerSubjects:policy.ownerSubjects,
   assertCurrentBuildPolicy:build.assertCurrent.bind(build),clock:runtime.clock});
  backupCodec=new RenewableTokenCodec({key:runtime.sessionKey,legacyKey:runtime.legacySessionKey,
   environment:runtime.environment,clock:runtime.clock});
  const authorizeIn=async(c,claims)=>{
   await verifySchemaTarget(c,expectedDatabase);
   await lockSecurityRevision(c);
   const actor=await catalog.actor(c,claims);
   if(actor.product!=='MASTER'||!['OWNER','ADMIN'].includes(actor.role))err('BACKUP_DENIED');
   await publication.assertCurrent(c,claims);
   return actor;
  };
  backup=new BackupService({...backupConfig,repository:actual,r1:{
   mode:'CONTROLLED',scope,epoch,ownerSubjects:policy.ownerSubjects,
   publishArchive:backupConfig.publishArchive,verifyArchive:backupConfig.verifyArchive,
   authorize:(claims,c)=>c?authorizeIn(c,claims):repository.transaction(db=>authorizeIn(db,claims))
  }});
 }
 let admitted=false,busy=false;
 async function check(){
  return repository.transaction(async c=>{
   await assertR1Inventory(c);
   const local=await readSpecialRoleSnapshot(c,policy);
   const ready=await register.assertReadyLocked({local,proveUnchanged:(a,b)=>proveUnchangedSpecialScope(c,a,b)});
   const evidence=await verifyStartup({client:c,database:expectedDatabase,scope,epoch,revision:local.revision,registerDigest:ready.digest});
   if(!evidence||evidence.database!==expectedDatabase||evidence.scope!==scope||evidence.epoch!==epoch||
    evidence.revision!==local.revision||evidence.registerDigest!==ready.digest||!hash(evidence.securityDigest)||
    evidence.pending!==false||evidence.verified!==true)err('IAM_R1_STARTUP_PROOF_REQUIRED');
   return true;
  });
 }
 // Explicit private startup admission; no auto-opening or DB writes.
 async function admit(){
  if(busy)err('IAM_R1_STARTUP_BUSY');
  admitted=false;busy=true;
  try{await check();admitted=true;return {status:'CONTROLLED_ADMITTED'};}
  finally{busy=false;}
 }
 async function readiness(){
  if(!admitted||busy)return false;
  try{await check();return admitted&&!busy;}catch{admitted=false;return false;}
 }
 const http=async(req,res)=>{
  if(!admitted||busy){res.writeHead(503,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end('{"error":"IAM_R1_NOT_ADMITTED"}');return;}
  return strict(req,res);
 };
 // Internal scheduler/operator ports, not HTTP routes. Restore target must
 // be externally isolated with old writers and in-flight work stopped.
 const refresh=async()=>publication.refresh();
 const reconcilePending=async op=>publication.reconcilePending(op);
 const restore=async archiveRef=>{
  if(busy)err('IAM_R1_STARTUP_BUSY');
  admitted=false;busy=true;
  try{return await reconcileQuarantinedSpecialRoles({repository,register,archiveRef,policy,verifyFullRecovery});}
  finally{busy=false;}
 };
 const backupOperation=async({bearer,action,body})=>{
  if(!backup||!admitted||busy)err('IAM_R1_BACKUP_NOT_ADMITTED');
  // No automatic tick, policy changes, deletion, or live recovery via this port.
  if(!['create','verify','restore-test','list'].includes(action))err('IAM_R1_BACKUP_ACTION_NOT_ADMITTED');
  return backup.handle(backupCodec.verify(bearer),action,body);
 };
 return Object.freeze({http,readiness,admit,refresh,reconcilePending,restore,backupOperation});
}


// IAM-MVP-FINAL-01: no special-role document writer, standalone signer,
// SQL-evidence gateway or PENDING/READY register. Preserve actual SQL
// recovery quarantine, exact R1 proof and existing private backup machinery.
export function createP22MvpCandidate({pool,expectedDatabase,scope,epoch,authority,
 verifyStartup,runtime,applicationConfig,backupConfig,backupDeferred=false,releaseBinding=null,normalPlane,privateControl,firstStartOperationId=null,staffAdmission=null,firstActivation=null}){
 if(!pool||typeof pool.connect!=='function'||!id(expectedDatabase)||!id(scope)||!id(epoch)||
  !runtime||!Array.isArray(runtime.ownerSubjects)||!runtime.ownerSubjects.length||
  !applicationConfig||!privateControl||typeof normalPlane?.readiness!=='function'||
  typeof backupDeferred!=='boolean'||(backupDeferred?(backupConfig!==null||verifyStartup!==null||!id(firstStartOperationId)||typeof releaseBinding?.readStartupBackup!=='function'):(!backupConfig||[verifyStartup,backupConfig.publishArchive,backupConfig.verifyArchive].some(f=>typeof f!=='function')))||
  [authority?.withCurrent,authority?.currentHead,authority?.assertGrant,authority?.admitEnrollment,
   authority?.enrollmentDevice,authority?.offerEnrollment].some(f=>typeof f!=='function'))
  err('IAM_MVP_CANDIDATE_CONFIG');
 const clock=runtime.clock??(()=>Math.floor(Date.now()/1000));
 const actual=new PostgresRepository(pool,{expectedDatabase,clock});
 const transact=actual.transaction.bind(actual);
 actual.transaction=(fn,options={})=>trackGas7Transaction(onSettlement=>transact(fn,{...options,onSettlement}));
 const repository={transaction:fn=>actual.transaction(async c=>{
  await verifySchemaTarget(c,expectedDatabase);return fn(c);
 })};
 if(releaseBinding!==null&&[releaseBinding.releaseDraft,releaseBinding.publishReleaseArchive,releaseBinding.readStartupBackup].some(f=>typeof f!=='function'))err('IAM_RELEASE_BINDING_REQUIRED');
 const strict=createStrictIamHandler({...runtime,clock,repository,
  rolePublication:null,mvpAuthority:authority,staffAdmission,
  applicationConfig:{...applicationConfig,...(releaseBinding&&!backupDeferred?{releasePrepare}:backupDeferred?{releasePrepare:null}:{})},enabled:true,adminEnabled:true});
 const policy=new AndroidBuildPolicy(runtime.buildPolicy);
 const catalog=new RenewableCatalogRepository(repository,{ownerSubjects:runtime.ownerSubjects,
  assertCurrentBuildPolicy:policy.assertCurrent.bind(policy),clock,
  assertExternalGrant:binding=>authority.assertGrant(binding)});
 const codec=new RenewableTokenCodec({key:runtime.sessionKey,legacyKey:runtime.legacySessionKey,
  environment:runtime.environment,clock});
 async function authorizeIn(c,claims){
  await verifySchemaTarget(c,expectedDatabase);await lockSecurityRevision(c);
  const actor=await catalog.actor(c,claims);
  if(actor.product!=='MASTER'||!['OWNER','ADMIN'].includes(actor.role))err('BACKUP_DENIED');
  return actor;
 }
 const backup=backupDeferred?null:new BackupService({...backupConfig,repository:actual,products:null,r1:{
  mode:'CONTROLLED',scope,epoch,ownerSubjects:runtime.ownerSubjects,
  publishArchive:backupConfig.publishArchive,verifyArchive:backupConfig.verifyArchive,
  authorize:(claims,c)=>c?authorizeIn(c,claims):repository.transaction(db=>authorizeIn(db,claims))
 }});
 async function releasePrepare(claims,q){
  if(backupDeferred)err('P22_STAGE2_DEFERRED');
  if(!releaseBinding||!admitted||busy)err('IAM_R1_NOT_ADMITTED');
  const claim=await releaseBinding.releaseDraft(q);
  const evidence=await backup.releaseArchive(claims,{claim,operationId:q.operationId,commitSha:q.commitSha});
  return releaseBinding.publishReleaseArchive({...q,evidence});
 }
 let admitted=false,busy=false;
 const check=(operationId,{prepare=false}={})=>authority.withCurrent({kind:'startup',operationId},async()=>{
  const head=authority.currentHead();
  if(head.scope!==scope||head.epoch!==epoch||!hash(head.digest))err('IAM_MVP_CURRENT_HEAD_REQUIRED');
  const currentBackup=releaseBinding?await releaseBinding.readStartupBackup():null;
  if(currentBackup?.mode==='GREENFIELD'){
   if(currentBackup.database!==expectedDatabase||currentBackup.startupOperationId!==operationId)err('IAM_GREENFIELD_CONFIG');
   assertVirginAuthority(await authority.readFloor(head),runtime.ownerSubjects[0]);
   // Only the configured Compute cold start enters the fixed DDL path.
   // migrate owns the exact database check, lock, pre-DDL virgin check,
   // pinned scripts, transaction rollback and post-DDL checks.
   const binding={database:expectedDatabase,scope,epoch,targetRef:currentBackup.targetRef,
    operationId:currentBackup.operationId,startupOperationId:operationId,
    installationAuthorizationRef:currentBackup.installationAuthorizationRef,authorityDigest:head.digest};
   const nativeReceipt=greenfieldReceipt(binding);
   if(prepare)await actual.migrate({greenfield:binding});
   // Independent committed readback before the existing startup settlement.
   return actual.transaction(async c=>{
    await verifySchemaTarget(c,expectedDatabase);await assertR1Inventory(c);
    await assertVirginTarget(c,{nativeReceipt});await assertGreenfieldTriggers(c);return true;
   },{readOnly:true,applyFailureInjection:false});
  }
  if(prepare)err('IAM_GREENFIELD_ADMISSION_REQUIRED');
  // A stage-1 process can only qualify its actual greenfield installation.
  // Updates/recovery retain their real archive requirement, never fake PASS.
  if(backupDeferred)err('P22_STAGE2_DEFERRED');
  return actual.transaction(async c=>{
   await verifySchemaTarget(c,expectedDatabase);await assertR1Inventory(c);
   const state=(await c.query("SELECT revision,recovery_status FROM p22_stage26.iam_security_state WHERE scope='global'")).rows;
   if(state.length!==1||state[0].recovery_status!=='READY')err('IAM_RECOVERY_CLOSED');
   const revision=String(state[0].revision);
   await normalPlane.assertClosed();
   const evidence=await verifyStartup({client:c,database:expectedDatabase,scope,epoch,
    revision,registerDigest:head.digest,registryHead:head,currentBackup});
   if(!evidence||evidence.database!==expectedDatabase||evidence.scope!==scope||
    evidence.epoch!==epoch||String(evidence.revision)!==revision||
    evidence.registerDigest!==head.digest||!hash(evidence.securityDigest)||
    evidence.verified!==true)err('IAM_MVP_STARTUP_PROOF_REQUIRED');
   return true;
  },{readOnly:true,applyFailureInjection:false});
 });
 async function admit(){
  if(busy||admitted)err('IAM_R1_STARTUP_BUSY');
  admitted=false;busy=true;
  try{
   // Only an explicitly configured first start on an empty namespace can
   // acquire a startup child claim and run the fixed initial schema.
   // Ordinary restart (including a prepared quarantined target) never
   // repeats DDL or automatically replays an unknown remote settlement.
   await prepareNativeFirstStart({repository:actual,expectedDatabase,operationId:firstStartOperationId,qualify:check});
   // Closed/quarantined targets expose process health only.
   await actual.transaction(async c=>{
    await verifySchemaTarget(c,expectedDatabase);await assertR1Inventory(c);
    const state=(await c.query("SELECT recovery_status FROM p22_stage26.iam_security_state WHERE scope='global'")).rows;
    if(state.length!==1||!['READY','QUARANTINED'].includes(state[0].recovery_status))err('IAM_RECOVERY_CLOSED');
    if(firstStartOperationId!==null&&state[0].recovery_status==='QUARANTINED'){
     const activation=await readFirstActivation(c);
     const nativeReceipt=await readGreenfieldReceipt(c,{database:expectedDatabase,scope,epoch,startupOperationId:firstStartOperationId},{activation});
     await assertVirginTarget(c,{nativeReceipt,activation});await assertGreenfieldTriggers(c);
    }
   },{readOnly:true,applyFailureInjection:false});
   admitted=true;return {status:'MVP_CONFIGURED'};
  }finally{busy=false;}
 }
 async function readiness(){
  if(!admitted||busy)return false;
  return normalPlane.readiness();
 }
 const http=async(req,res)=>{
  if(backupDeferred&&req.url==='/_iam/r1/p22/admin/release-prepare'){res.writeHead(503,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end('{"error":"P22_STAGE2_DEFERRED"}');return;}
  if(!admitted||busy){res.writeHead(503,{'Content-Type':'application/json','Cache-Control':'no-store'});
   res.end('{"error":"IAM_R1_NOT_ADMITTED"}');return;}
  return strict(req,res);
 };
 const backupOperation=async({bearer,action,body})=>{
  if(backupDeferred)err('P22_STAGE2_DEFERRED');
  if(!admitted||busy)err('IAM_R1_BACKUP_NOT_ADMITTED');
  if(!['create','verify','restore-test','list'].includes(action))err('IAM_R1_BACKUP_ACTION_NOT_ADMITTED');
  const claims=codec.verify(bearer);
  return authority.withCurrent({kind:'backup',action},()=>backup.handle(claims,action,body));
 };
 // No live restore, migration, scheduler, public backup route or legacy
 // authority write. Reconciliation of quarantined recovery needs actual D1-P.
 return Object.freeze({http,readiness,admit,backupOperation,backupMode:backupDeferred?'DEFERRED':'ENABLED',
  activateFirstStart:async signal=>{
   if(!admitted||busy||firstActivation===null)return 'SKIP';
   // Read-only prerequisites may be polled; mutation errors terminate this
   // attempt. A later process can only reconcile the exact durable phase.
   for(let i=0;i<120&&!signal?.aborted;i++){
    const result=await firstActivation();
    if(result!=='WAIT')return result;
    await new Promise(resolve=>setTimeout(resolve,2000));
   }
   return 'HOLD';
  },
  // Not mounted by compute.handler. Only the protected operator may call
  // exact controls, no user bearer or public control route.
  control:Object.freeze({...privateControl,qualifyStartup:operationId=>check(operationId)})});
}

// Bind the existing STAGING database and Drive vault once. The trusted
// deployment supplies only the actual GAS7/D1-P and R1 runtime parameters;
// no credentials or arbitrary module/URL are accepted from HTTP.
export function createHostedMvpRuntime(env,{pool,expectedDatabase,authorityConfig,
 runtime,verifyStartup,publishArchive,verifyArchive,budget}){
 const backupDeferred=env.P22_BACKUP==='disabled';
 if(env.P22_ENVIRONMENT!=='staging'||!authorityConfig||!runtime||
  !env.P22_GOOGLE_WEB_AUDIENCE||(!backupDeferred&&env.P22_BACKUP!=='enabled')||
  (backupDeferred?[verifyStartup,publishArchive,verifyArchive].some(f=>f!==null):[verifyStartup,publishArchive,verifyArchive].some(f=>typeof f!=='function')))err('IAM_MVP_HOST_CONFIG');
 const {scope,epoch}=authorityConfig;
 const ownerSubjects=[...parseOwnerSubjects(env.P22_GOOGLE_OWNER_SUBJECTS)];
 if(ownerSubjects.length!==1||authorityConfig.documentId!=='1CoUcj9w8ckWN7CvphAKUH0Zi-PTUhk7G7zoyQuH0jN4')err('IAM_MVP_AUTHORITY_CONFIG');
 const effect=createGas7EffectClient({...authorityConfig.effect,scope,epoch});
 const actualControl=new PostgresRepository(pool,{expectedDatabase,clock:runtime.clock});
 const controlRepo={transaction:(fn,options)=>actualControl.transaction(async c=>{
  await verifySchemaTarget(c,expectedDatabase);return fn(c);
 },options)};
 const pending=createPendingEnrollment({repository:controlRepo});
 let normalPlane;
 let clientCycle=null;
 async function processClientPending(){
  // A concurrent caller must recheck after a prior no-op scan; the verified
  // transaction may have committed just after that scan. A single task owns
  // each actual drain/publication cycle.
  if(clientCycle!==null)await clientCycle;
  if(clientCycle!==null)return clientCycle;
  const run=(async()=>{
   if(!(await pending.list()).some(x=>['CLIENT','MASTER'].includes(x.product)&&x.state==='PENDING'))return;
   const local=await normalPlane.inspect();
   if(local.state!=='OPEN')err('IAM_NORMAL_PLANE_CLOSED');
   const {record}=await authority.readFloor(local.head);
   const payload=record.authority;
   // Preserve the accepted virgin account-only OWNER bootstrap. Do not
   // consume a client offer that cannot yet be automatically published.
   const ownerAccount=payload.accounts.find(a=>a.role==='OWNER'&&!a.blocked);
   const established=!!ownerAccount&&payload.links.some(l=>l.uid===ownerAccount.uid&&l.product==='MASTER'&&l.deviceMode==='PERSONAL'&&l.status==='ACTIVE'&&l.admissionScope==='STAFF'&&l.staffRoleVersion===ownerAccount.roleVersion&&
      payload.installations.some(d=>d.iid===l.iid&&d.product==='MASTER'&&d.deviceMode==='PERSONAL'&&!d.blocked));
   // The existing first-OWNER path also uses this verified queue. Before
   // OWNER's first STAFF link, select only its exact verified Google subject;
   // GAS7 independently checks the virgin registry and attested device.
   const virgin=!established&&record.sequence===1&&payload.accounts.length===1&&ownerAccount?.subject===ownerSubjects[0]&&
     payload.securityRevision==='0'&&!payload.links.length&&!payload.installations.length;
   if(!established&&!virgin)return;
   const filter=virgin?{firstOwnerSubject:ownerSubjects[0]}:{};
   if(!(await pending.list(filter)).some(x=>x.state==='PENDING'))return;
   await normalPlane.autoEnrollmentCycle(async owner=>{
    // Re-read after drain: the durable queue now includes every enrollment
    // that actually committed before exclusive ownership was acquired.
    for(const entry of await pending.list(filter)){
     if(['CLIENT','MASTER'].includes(entry.product)&&entry.state==='PENDING'){
      await submitPending(entry.offerId,owner,entry.product);
      if(virgin)break; // exactly one first device, no second staff admission
     }
    }
   });
  })();
  clientCycle=run;
  try{return await run;}finally{if(clientCycle===run)clientCycle=null;}
 }
 const authority=createGas7AuthorityReader({...authorityConfig,...createGas7R1Bindings(ownerSubjects[0]),
  withFence:async(purpose,perform)=>{
   // Explicit qualification or release only. Normal compute startup never
   // calls the private qualification method.
   if(purpose?.kind==='startup')return effect.withFence(purpose,perform);
   if(purpose?.kind==='request'&&purpose.path==='/_iam/r1/p22/admin/release-prepare'){
    await normalPlane.assertClosed();return effect.withFence(purpose,perform);
   }
   try{return await normalPlane.withFence(purpose,perform);}
   catch(e){
    // Only the known committed pending result after normal settlement can
    // trigger delivery. No arbitrary request fields or unverified offers.
    if(purpose?.kind==='request'&&purpose.path==='/_iam/r1/enroll/complete'&&e?.code==='IAM_ENROLLMENT_PENDING')
     await processClientPending();
    throw e;
   }
  },offerEnrollment:pending.store});
 normalPlane=createNormalPlane({repository:controlRepo,expectedDatabase,scope,epoch,
  targetRef:authorityConfig.effect.targetRef,principal:authorityConfig.effect.principal,
  control:effect,readFloor:authority.readFloor,track:trackNormalEffect,ordinaryRequest:isOrdinaryP22Request,finishFirstActivation:completeFirstActivation});
 // Narrow server-side delivery of a human-approved STAFF transition.
 // Do not share the queue's closure with an unrelated human proof.
 async function staffAdmission(q,actor){
  if(q.targetRef!==authorityConfig.effect.targetRef||actor.uid!==q.request.actorUid||actor.iid!==q.request.actorIid)err('IAM_STAFF_REQUEST_INVALID');
  let receipt=null,knownDenial=null,before=null;
  const opened=await normalPlane.autoEnrollmentCycle(async owner=>{
   await normalPlane.assertClosed(owner);
   const local=await normalPlane.inspect();before=local.head;
   if(before.digest!==q.expectedDigest){knownDenial='GAS7_STATE_CONFLICT';return;}
   await authority.readFloor(before);
   receipt=await effect.publishStaff(q);
   if(receipt?.staffDenied){knownDenial=receipt.staffDenied;return;}
   if(!receipt||typeof receipt.changed!=='boolean'||receipt.uid!==q.request.uid||receipt.iid!==q.request.iid||
      receipt.roleVersion!==q.request.expectedRoleVersion||receipt.admissionScope!=='STAFF'||
      (receipt.changed?receipt.operationId!==q.requestId:receipt.operationId!==undefined&&receipt.operationId!==q.requestId)||!hash(receipt.digest)||receipt.sequence!==before.sequence+(receipt.changed?1:0)||
      !receipt.changed&&receipt.digest!==before.digest||
      typeof receipt.trustRevision!=='string'||!/^[1-9][0-9]{0,18}$/.test(receipt.trustRevision)||
      BigInt(receipt.trustRevision)!==BigInt(q.request.expectedTrustRevision)+(receipt.changed?1n:0n))
    err('IAM_STAFF_SETTLEMENT_UNKNOWN');
  });
  // Even a positively denied action reopens only via the same protected floor
  // check. An uncertain mutation throws before opening and must be inspected.
  if(knownDenial){const e=Error(knownDenial);e.code=knownDenial;e.status=knownDenial==='GAS7_OPERATION_DENIED'?403:409;throw e;}
  if(opened.head.digest!==receipt.digest||opened.head.sequence!==receipt.sequence||
     receipt.changed&&opened.head.operationId!==q.requestId)err('IAM_STAFF_READBACK_UNKNOWN');
  const {record}=await authority.readFloor(opened.head),p=record.authority;
  const a=p.accounts.find(x=>x.uid===receipt.uid),l=p.links.find(x=>x.uid===receipt.uid&&x.iid===receipt.iid),d=p.installations.find(x=>x.iid===receipt.iid);
  if(!a||!l||!d||a.blocked||d.blocked||a.role!==receipt.role||a.roleVersion!==receipt.roleVersion||
     l.status!=='ACTIVE'||l.admissionScope!=='STAFF'||l.staffRoleVersion!==a.roleVersion||l.trustRevision!==receipt.trustRevision)
    err('IAM_STAFF_READBACK_UNKNOWN');
  return receipt;
 }
 const firstStart=env.P22_GREENFIELD_FIRST_START??null,firstCommit=env.P22_GREENFIELD_COMMIT_SHA??null;
 if((backupDeferred||firstCommit!==null)&&(!/^[a-f0-9]{40}$/.test(firstCommit)||!id(firstStart)))err('IAM_FIRST_ACTIVATION_CONFIG');
 const activationExpected={database:expectedDatabase,scope,epoch,targetRef:authorityConfig.effect.targetRef,
  startupOperationId:firstStart,commitSha:firstCommit,principal:authorityConfig.effect.principal};
 async function initialize(operationId,activation=null){
   if(!id(operationId))err('IAM_GREENFIELD_OPERATION_REQUIRED');
   const local=await normalPlane.inspect();
   if(local.initialized){
    if(local.state==='QUARANTINED'||local.state==='MISSING')err('IAM_RECOVERY_CLOSED');
    return {state:'LOCAL_ALREADY_INITIALIZED',head:local.head};
   }
   if(local.state!=='QUARANTINED')err('IAM_GREENFIELD_NOT_VIRGIN');
   if(activation!==null){
    validateFirstActivationProof(activation.proof,activationExpected);
    if(activation.state!=='STARTED'||activation.proof.initializeOperationId!==operationId)err('IAM_FIRST_ACTIVATION_MISMATCH');
   }
   return effect.withFence({kind:'greenfield',operationId},async head=>{
    const current=await authority.readFloor(head);assertVirginAuthority(current,ownerSubjects[0]);
    if(activation!==null&&head.digest!==activation.proof.authorityDigest)err('IAM_FIRST_ACTIVATION_MISMATCH');
    return normalPlane.initialize({head,owner:activation===null?null:operationId,verifyVirgin:async c=>{
     await assertR1Inventory(c);
     const marker=await readFirstActivation(c);
     if(digest(marker)!==digest(activation))err('IAM_FIRST_ACTIVATION_MISMATCH');
     const nativeReceipt=await readGreenfieldReceipt(c,{database:expectedDatabase,scope,epoch,targetRef:authorityConfig.effect.targetRef,authorityDigest:head.digest},{activation});
     return assertVirginTarget(c,{nativeReceipt,activation});
    }});
   });
 }
 const privateControl={
  initialize:operationId=>initialize(operationId),
  inspect:normalPlane.inspect,
  open:normalPlane.open,close:normalPlane.close,reconcileOpen:normalPlane.reconcileOpen,
  reconcileClose:normalPlane.reconcileClose,finishConfirmedClose:normalPlane.finishConfirmedClose,
  listPending:pending.list,
  submitPending:offerId=>submitPending(offerId,null)
 };
 async function submitPending(offerId,owner,product=null){
   await normalPlane.assertClosed(owner);
   const offer=await pending.begin(offerId,owner===null?null:product);
   try{
    await effect.withFence({kind:'request',path:'/_iam/r1/enroll/complete',operationId:offerId},async head=>{
     await authority.readFloor(head);
     await effect.offerEnrollment({...offer,purpose:'REGISTER'});
     const e=Error('IAM_ENROLLMENT_PENDING');e.code='IAM_ENROLLMENT_PENDING';e.status=409;throw e;
    });
   }catch(e){if(e?.code!=='IAM_ENROLLMENT_PENDING')throw e;}
   await pending.submitted(offerId);
   return {state:'OFFER_SUBMITTED',offerId};
 }
 // The only new orchestration port is internal to the existing Compute.
 // A protected release pin selects the process/candidate; GAS7 confirms
 // the exact committed delivery. Never trust a flag alone.
 const firstActivation=firstCommit===null?null:()=>continueFirstActivation({
  inspect:normalPlane.inspect,
  readMarker:()=>controlRepo.transaction(c=>readFirstActivation(c),{readOnly:true,applyFailureInjection:false}),
  readReceipt:()=>controlRepo.transaction(c=>readGreenfieldReceipt(c,{database:expectedDatabase,scope,epoch,targetRef:activationExpected.targetRef,startupOperationId:firstStart}),{readOnly:true,applyFailureInjection:false}),
  readApproval:async receipt=>{
   let proof;
   try{proof=await effect.readFirstActivation({commitSha:firstCommit,operationId:receipt.operationId,
    startupOperationId:firstStart,database:expectedDatabase,installationAuthorizationRef:receipt.installationAuthorizationRef,
    authorityDigest:receipt.authorityDigest});}
   catch(e){if(['IAM_EFFECT_NOT_ADMITTED','IAM_EFFECT_TRANSPORT_UNKNOWN','IAM_EFFECT_BUSY'].includes(e?.code))return null;throw e;}
   return validateFirstActivationProof(proof,{...activationExpected,operationId:receipt.operationId,
    installationAuthorizationRef:receipt.installationAuthorizationRef,authorityDigest:receipt.authorityDigest});
  },
  reserve:proof=>controlRepo.transaction(c=>reserveFirstActivation(c,proof),{applyFailureInjection:false}),
  initialize:marker=>initialize(marker.proof.initializeOperationId,marker),
  verifyInitialized:async(marker,head)=>{
   validateFirstActivationProof(marker.proof,activationExpected);
   if(head?.sequence!==1||head.scope!==scope||head.epoch!==epoch||head.digest!==marker.proof.authorityDigest)err('IAM_FIRST_ACTIVATION_MISMATCH');
   assertVirginAuthority(await authority.readFloor(head),ownerSubjects[0]);
   await effect.verifyFirstInitialization(marker.proof.initializeOperationId,head);
  },
  open:normalPlane.open,reconcileOpen:normalPlane.reconcileOpen,readiness:normalPlane.readiness
 });
 const config=backupDeferred?createStagingMediaConfig(env,{pool}):createStagingBackupConfig(env,{pool,budget});
 if(!backupDeferred&&env.P22_BACKUP_PRIVATE_FOLDER_ID!=='1WwvrZWNmldIB6zQG67cVxdxH4B-_-_gc')err('IAM_MVP_BACKUP_DESTINATION');
 const mediaKey=secret(env.P22_DRIVE_VAULT_KEY);
 const legacySessionKey=null; // greenfield: no historical token key is required
 const applicationConfig={store:config.sourceStore,mediaKey,
  eventsEnabled:env.P22_ADMIN_EVENTS==='enabled',
  driveQuota:async()=> (await config.sourceStore()).storageQuota(),
  driveBinding:digest(['storage-quota',env.P22_DRIVE_CLIENT_ID,env.P22_DRIVE_PROBE_FOLDER_ID])};
 return createP22MvpCandidate({pool,expectedDatabase,scope,epoch,authority,verifyStartup,
  runtime:{...runtime,environment:env.P22_ENVIRONMENT,googleAudience:env.P22_GOOGLE_WEB_AUDIENCE,
   ownerSubjects,legacySessionKey,allowNew:true},
  applicationConfig,backupDeferred,backupConfig:backupDeferred?null:{...config,publishArchive,verifyArchive},releaseBinding:effect,normalPlane,privateControl,
  firstStartOperationId:firstStart,staffAdmission,firstActivation});
}
