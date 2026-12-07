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
import {createGas7EffectClient,trackGas7Transaction} from './gas7_effect_client.mjs';
import {createStagingBackupConfig} from '../../adapters/backup_runtime.mjs';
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
 verifyStartup,runtime,applicationConfig,backupConfig,releaseBinding=null}){
 if(!pool||typeof pool.connect!=='function'||!id(expectedDatabase)||!id(scope)||!id(epoch)||
  !runtime||!Array.isArray(runtime.ownerSubjects)||!runtime.ownerSubjects.length||
  !applicationConfig||!backupConfig||
  [authority?.withCurrent,authority?.currentHead,authority?.assertGrant,authority?.admitEnrollment,
   authority?.enrollmentDevice,authority?.offerEnrollment,
   verifyStartup,backupConfig.publishArchive,backupConfig.verifyArchive].some(f=>typeof f!=='function'))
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
  rolePublication:null,mvpAuthority:authority,
  applicationConfig:{...applicationConfig,...(releaseBinding?{releasePrepare}: {})},enabled:true,adminEnabled:true});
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
 const backup=new BackupService({...backupConfig,repository:actual,products:null,r1:{
  mode:'CONTROLLED',scope,epoch,ownerSubjects:runtime.ownerSubjects,
  publishArchive:backupConfig.publishArchive,verifyArchive:backupConfig.verifyArchive,
  authorize:(claims,c)=>c?authorizeIn(c,claims):repository.transaction(db=>authorizeIn(db,claims))
 }});
 async function releasePrepare(claims,q){
  if(!releaseBinding||!admitted||busy)err('IAM_R1_NOT_ADMITTED');
  const claim=await releaseBinding.releaseDraft(q);
  const evidence=await backup.releaseArchive(claims,{claim,operationId:q.operationId,commitSha:q.commitSha});
  return releaseBinding.publishReleaseArchive({...q,evidence});
 }
 let admitted=false,busy=false;
 const check=()=>authority.withCurrent({kind:'startup'},()=>actual.transaction(async c=>{
  // GAS7 r4 permits only this read/check under an active DEPLOY/MANUAL
  // parent. PostgreSQL itself enforces READ ONLY; no migration, row locks,
  // publication, archive creation or recovery writes in this callback.
  await verifySchemaTarget(c,expectedDatabase);
  await assertR1Inventory(c);
  const state=(await c.query("SELECT revision,recovery_status FROM p22_stage26.iam_security_state WHERE scope='global'")).rows;
  if(state.length!==1||state[0].recovery_status!=='READY')err('IAM_RECOVERY_CLOSED');
  const revision=String(state[0].revision),head=authority.currentHead();
  if(head.scope!==scope||head.epoch!==epoch||!hash(head.digest))err('IAM_MVP_CURRENT_HEAD_REQUIRED');
  // Actual local evidence and verified archive/rollback are bound by the
  // protected executor. Never infer them from the external grant alone.
  const currentBackup=releaseBinding?await releaseBinding.readStartupBackup():null;
  const evidence=await verifyStartup({client:c,database:expectedDatabase,scope,epoch,
   revision,registerDigest:head.digest,registryHead:head,currentBackup});
  if(!evidence||evidence.database!==expectedDatabase||evidence.scope!==scope||
   evidence.epoch!==epoch||String(evidence.revision)!==revision||
   evidence.registerDigest!==head.digest||!hash(evidence.securityDigest)||
   evidence.verified!==true)err('IAM_MVP_STARTUP_PROOF_REQUIRED');
  return true;
 },{readOnly:true,applyFailureInjection:false}));
 async function admit(){
  if(busy||admitted)err('IAM_R1_STARTUP_BUSY');
  admitted=false;busy=true;
  try{await check();admitted=true;return {status:'MVP_ADMITTED'};}
  finally{busy=false;}
 }
 async function readiness(){
  // Startup admission is a single process-lifetime check, not an anonymous
  // /readyz-triggered startup subclaim. Every protected request still obtains
  // a fresh current external grant. This health projection grants no rights.
  if(!admitted||busy)return false;
  try{return await actual.transaction(async c=>{
   await verifySchemaTarget(c,expectedDatabase);
   const state=(await c.query("SELECT recovery_status FROM p22_stage26.iam_security_state WHERE scope='global'")).rows;
   return admitted&&!busy&&state.length===1&&state[0].recovery_status==='READY';
  },{readOnly:true,applyFailureInjection:false});}catch{return false;}
 }
 const http=async(req,res)=>{
  if(!admitted||busy){res.writeHead(503,{'Content-Type':'application/json','Cache-Control':'no-store'});
   res.end('{"error":"IAM_R1_NOT_ADMITTED"}');return;}
  return strict(req,res);
 };
 const backupOperation=async({bearer,action,body})=>{
  if(!admitted||busy)err('IAM_R1_BACKUP_NOT_ADMITTED');
  if(!['create','verify','restore-test','list'].includes(action))err('IAM_R1_BACKUP_ACTION_NOT_ADMITTED');
  const claims=codec.verify(bearer);
  return authority.withCurrent({kind:'backup',action},()=>backup.handle(claims,action,body));
 };
 // No live restore, migration, scheduler, public backup route or legacy
 // authority write. Reconciliation of quarantined recovery needs actual D1-P.
 return Object.freeze({http,readiness,admit,backupOperation});
}

// Bind the existing STAGING database and Drive vault once. The trusted
// deployment supplies only the actual GAS7/D1-P and R1 runtime parameters;
// no credentials or arbitrary module/URL are accepted from HTTP.
export function createHostedMvpRuntime(env,{pool,expectedDatabase,authorityConfig,
 runtime,verifyStartup,publishArchive,verifyArchive,budget}){
 if(env.P22_ENVIRONMENT!=='staging'||!authorityConfig||!runtime||
  !env.P22_GOOGLE_WEB_AUDIENCE||
  [verifyStartup,publishArchive,verifyArchive].some(f=>typeof f!=='function'))err('IAM_MVP_HOST_CONFIG');
 const {scope,epoch}=authorityConfig;
 const ownerSubjects=[...parseOwnerSubjects(env.P22_GOOGLE_OWNER_SUBJECTS)];
 if(ownerSubjects.length!==1||authorityConfig.documentId!=='1CoUcj9w8ckWN7CvphAKUH0Zi-PTUhk7G7zoyQuH0jN4')err('IAM_MVP_AUTHORITY_CONFIG');
 const effect=createGas7EffectClient({...authorityConfig.effect,scope,epoch});
 const authority=createGas7AuthorityReader({...authorityConfig,...createGas7R1Bindings(ownerSubjects[0]),withFence:effect.withFence,offerEnrollment:effect.offerEnrollment});
 const config=createStagingBackupConfig(env,{pool,budget});
 if(env.P22_BACKUP_PRIVATE_FOLDER_ID!=='1WwvrZWNmldIB6zQG67cVxdxH4B-_-_gc')err('IAM_MVP_BACKUP_DESTINATION');
 const mediaKey=secret(env.P22_DRIVE_VAULT_KEY);
 const legacySessionKey=secret(env.P22_GOOGLE_SESSION_KEY);
 const applicationConfig={store:config.sourceStore,mediaKey,
  eventsEnabled:env.P22_ADMIN_EVENTS==='enabled',
  driveQuota:async()=> (await config.sourceStore()).storageQuota(),
  driveBinding:digest(['storage-quota',env.P22_DRIVE_CLIENT_ID,env.P22_DRIVE_PROBE_FOLDER_ID'])};
 return createP22MvpCandidate({pool,expectedDatabase,scope,epoch,authority,verifyStartup,
  runtime:{...runtime,environment:env.P22_ENVIRONMENT,googleAudience:env.P22_GOOGLE_WEB_AUDIENCE,
   ownerSubjects,legacySessionKey,allowNew:true},
  applicationConfig,backupConfig:{...config,publishArchive,verifyArchive},releaseBinding:effect});
}
