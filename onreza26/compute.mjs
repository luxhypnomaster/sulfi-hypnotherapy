import {e0Database,e0Operations,e0PreflightPath,e0RuntimeAllowed,isE0Profile} from './core/e0_profile.mjs';
import {createServer} from 'node:http';
import {startupFailure} from './core/startup_diagnostics.mjs';
import {pathToFileURL} from 'node:url';
import {sign,verify,secret,fail,checkSession} from './core/security.mjs';
import {digest} from './core/contracts.mjs';
import {probeSchema,schemaProfile} from './core/schema_profile.mjs';
import {serviceAdmission} from './light.nrz-fn.mjs';
import {migrationOperation} from './core/staging_migration.mjs';
import {technicalWindowOpen} from './core/technical_window.mjs';
import {driveOAuthBootstrap,driveSetupPath,driveBootstrapWindowMs} from './core/drive_oauth_bootstrap.mjs';
import {driveRotationPinPath,driveRotationPinWindow,driveRotationPin} from './core/drive_rotation_pin.mjs';
import {googleDriveOwner} from './adapters/drive_oauth_owner.mjs';
import {StagingAdmin} from './adapters/staging_admin.mjs';
import {AdminV1,adminV1Routes} from './adapters/admin_v1.mjs';
import {editMetadataBatch} from './adapters/catalog_metadata_batch.mjs';
import {CapsuleJobs} from './adapters/capsule_jobs.mjs';
import {ContentV2} from './adapters/content_v2.mjs';
import {capability,fields} from './core/capsule_meta_v2.mjs';
import {CourseApi} from './adapters/course.mjs';
import {PackageAdmission} from './adapters/package_admission.mjs';
import {driveProbeControl,driveProbePath} from './core/drive_probe_control.mjs';
import {DriveBinaryStore,driveChunkBytes} from './adapters/drive_binary.mjs';
import {PackageMedia,packageMediaPath} from './adapters/package_media.mjs';
import {backupActions} from './adapters/backup_service.mjs';
import {driveOAuthVault,vaultDriveCredential} from './adapters/drive_oauth_vault.mjs';

const backupPrefix='/_staging/admin/backup/';
const adminRoutes = new Set(['/_staging/admin/overview','/_staging/admin/installation']);
const metadataRoutes=new Set(['/_staging/catalog/metadata-preview','/_staging/catalog/metadata-apply']);
const metadataBatchRoutes=new Set(['/_staging/catalog/metadata-batch-preview','/_staging/catalog/metadata-batch-apply']);
const courseRoutes=new Set(['/_staging/course/get','/_staging/course/publish','/_staging/course/admit','/_staging/course/install']);
const v2Prefix='/_staging/content/v2/';
const v2Actions=new Set(['capabilities','upload-plan','download-plan','course-admit','prepare','publish','install']);
const proofPrefix='/_staging/capsules/v2/';
const proofActions=new Set(['submit','status','run']);
const publishCourseV2='/_staging/course/publish-v2';
const transferRoutes = new Set(['/_staging/transfer/admit','/_staging/transfer/status','/_staging/transfer/cancel','/_staging/transfer/file']);
const defaultDriveOrigin = 'https://protocol22-staging-protokol22.onreza.app';
export function handler({iamR1=null,repository,identityKey,sessionKey,verifyGoogleIdentity=null,applyMigration=null,inspectE0=null,driveSetup=null,rotationPin=null,driveProbe=null,packageGate=null,packageMedia=null,courses=null,capsuleProofs=null,contentV2=null,capsuleJobs=null,backup=null,admin=null,adminV1=null,env={},checkSchema=null,enabled=false,syntheticUntil=null,clock=()=>Math.floor(Date.now()/1000)}={}) {
 // Exclusive controlled R1 profile; no fallback to legacy session/ACL paths.
 if(iamR1!==null){
  if(enabled||repository||identityKey||sessionKey||verifyGoogleIdentity||applyMigration||inspectE0||driveSetup||rotationPin||driveProbe||packageGate||packageMedia||courses||capsuleProofs||contentV2||capsuleJobs||backup||admin||adminV1||checkSchema||
   typeof iamR1.http!=='function'||typeof iamR1.readiness!=='function')fail('IAM_R1_PROFILE_CONFLICT');
  return async(req,res)=>{
   const reply=(status,body)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(body));};
   if(req.url==='/healthz'||req.url==='/readyz'){
    if(req.method!=='GET')return reply(405,{error:'METHOD_NOT_ALLOWED'});
    if(req.url==='/healthz')return reply(200,{status:'ok',profile:'iam-r1-candidate'});
    try{const ready=await iamR1.readiness();return reply(ready===true?200:503,{status:ready===true?'ready':'not_ready',...(iamR1.backupMode==='DEFERRED'?{backup:'DEFERRED'}:{})});}
    catch{return reply(503,{status:'not_ready'});}
   }
   if(iamR1.backupMode==='DEFERRED'&&req.url?.startsWith(backupPrefix))return reply(503,{error:'P22_STAGE2_DEFERRED'});
   if(typeof req.url!=='string'||!req.url.startsWith('/_iam/r1/'))return reply(404,{error:'NOT_FOUND'});
   return iamR1.http(req,res);
  };
 }
 if ((capsuleProofs || contentV2 || capsuleJobs) && !packageMedia) fail('CAPSULE_CAPABILITY_REQUIRES_MEDIA');
 if (contentV2 && (!capsuleJobs || !packageGate)) fail('CAPSULE_V2_CONFIG_REQUIRED');
 if (contentV2) packageGate.v2=contentV2;
 return async function(req,res) {
  const reply=(status,body,headers)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store',...headers});res.end(JSON.stringify(body));};
  try {
   if (rotationPin && req.url===driveRotationPinPath) return await rotationPin(req,reply);
   if (driveProbe && req.url===driveProbePath) return driveProbe(req,reply);
   if (driveSetup && req.url?.startsWith(driveSetupPath) && await driveSetup(req,res)) return;
   if(req.url==='/healthz'){if(req.method!=='GET')return reply(405,{error:'METHOD_NOT_ALLOWED'});return reply(200,{status:'ok',environment:'staging'});}
   if (inspectE0 && req.url===e0PreflightPath) {
    if(req.method!=='POST')return reply(405,{error:'METHOD_NOT_ALLOWED'});
    return reply(200,await callMigrationOperator(req,inspectE0));
   }
   const contentAction=contentV2 && req.url?.startsWith(v2Prefix) && req.url.slice(v2Prefix.length);
   const proofAction=capsuleJobs && req.url?.startsWith(proofPrefix) && req.url.slice(proofPrefix.length);
   const courseV2=courses && contentV2 && req.url===publishCourseV2;
   const backupAction=backup && req.url?.startsWith(backupPrefix) && req.url.slice(backupPrefix.length);
   const adminAction=adminV1 && adminV1Routes.get(req.url);
   if(!(backupAction && backupActions.has(backupAction)) && !['/_staging/session/restore','/_staging/session/google','/_staging/catalog/publish',
    '/_staging/catalog/sql-head','/_staging/catalog/snapshot','/_staging/ops/migrate'].includes(req.url)
    && !v2Actions.has(contentAction) && !proofActions.has(proofAction) && !courseV2 && !adminAction
    && !(courses && courseRoutes.has(req.url)) && !(packageMedia && (packageMediaPath(req.url)||metadataRoutes.has(req.url)||metadataBatchRoutes.has(req.url)||req.url==='/_staging/catalog/publish-committed')) && !(packageGate && transferRoutes.has(req.url)) && !(admin && adminRoutes.has(req.url)))return reply(404,{error:'NOT_FOUND'});
   if((packageMedia && req.url==='/_staging/catalog/publish') || (contentAction==='course-admit' && !courses))return reply(404,{error:'NOT_FOUND'});
   if(req.method!=='POST')return reply(405,{error:'METHOD_NOT_ALLOWED'});
   if(!enabled||!repository)fail('STAGING_SYNTHETIC_DISABLED');
   if(req.url!=='/_staging/ops/migrate') {
    const blocked=serviceAdmission(env);
    if(blocked)return reply(503,blocked.body,blocked.headers);
   }
   if (syntheticUntil !== null && !technicalWindowOpen(syntheticUntil,clock())) {
    fail('STAGING_WINDOW_CLOSED',403);
   }
   if (req.url === '/_staging/ops/migrate') {
    if (!applyMigration) fail('MIGRATION_WINDOW_CLOSED',403);
    return reply(200,await callMigrationOperator(req,applyMigration));
   }
   const bearer=operatorBearer(req);
   // Validate before reading request body, invoking SQL, or trusting forwarded headers.
   const googleRestore = req.url==='/_staging/session/google';
   const syntheticRestore = req.url==='/_staging/session/restore';
   const googleMode = typeof verifyGoogleIdentity === 'function';
   const sessionIssuer = googleMode ? 'urn:alchemist:staging27' : 'urn:alchemist:staging26';
   if (googleRestore && !googleMode || syntheticRestore && googleMode) fail('IDENTITY_MODE_DENIED',403);
   const claims = googleRestore
    ? await verifyGoogleIdentity(bearer)
    : verify(bearer,syntheticRestore?identityKey:sessionKey,{
      issuer:syntheticRestore?'urn:alchemist:synthetic-idp':sessionIssuer,
      audience:syntheticRestore?'staging26-bootstrap':'protocol22-staging',
      kind:syntheticRestore?'identity':'session',clock});
   if(checkSchema)await checkSchema();
   const maxBody=packageMedia && req.url==='/_staging/transfer/upload-chunk'
    ? 4*Math.ceil(driveChunkBytes/3)+2048
    : adminAction ? 8192
    : metadataBatchRoutes.has(req.url) ? 256*1024
    : req.url==='/_staging/course/publish' || courseV2 ? 160*1024
    : contentAction==='upload-plan' ? 2*1024*1024 : 32768;
   const chunks = [];
   let length = 0;
   for await (const chunk of req) {
    length += chunk.length;
    if (length > maxBody) fail('BODY_TOO_LARGE',413);
    chunks.push(chunk);
   }
   let q;try {q=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));}catch {fail('INVALID_JSON',422);}
   if(!q||typeof q!=='object'||Array.isArray(q))fail('INVALID_JSON_OBJECT',422);
   if(googleRestore || syntheticRestore){
    const s=await repository.restore(claims,q.installationId,q.requestId,{allowNew:true});
    const exp = Math.min(s.expiresAt, claims.exp);
    if (exp <= clock()) fail('AUTH_REQUIRED',401);
    const token = sign({iss:sessionIssuer,aud:'protocol22-staging',kind:'session',sub:s.uid,sid:s.sid,iid:s.iid,rv:s.roleVersion,scopes:s.scopes,iat:clock(),exp},sessionKey);
    return reply(200, googleRestore ? {token, uid:s.uid, role:s.role, expiresAt:exp * 1000} : {token});
   }
   if(contentAction==='capabilities') {
    if (!fields(q,'scope')) fail('INVALID_HEAD_REQUEST',422);
    if (q.scope!=='client:public') fail('SCOPE_DENIED',403);
    checkSession(await repository.session(claims.sid),claims,clock());
    return reply(200,{capabilities:[capability,...(courses?['p22.courses.v2']:[])]});
   }
   if(v2Actions.has(contentAction)) return reply(200,await contentV2.handle(claims,contentAction,q));
   if(proofActions.has(proofAction)) return reply(200,await capsuleJobs.handle(claims,proofAction,q));
   if(courseV2) return reply(200,await courses.handle(claims,'publish-v2',q));
   if(courses && courseRoutes.has(req.url)) return reply(200,await courses.handle(claims,req.url.split('/').at(-1),q));
   if(metadataBatchRoutes.has(req.url)) return reply(200,await editMetadataBatch(repository,claims,q,{
    apply:req.url.endsWith('/metadata-batch-apply'),previewKey:sessionKey,
   }));
   if(metadataRoutes.has(req.url)) return reply(200,await repository.editPublicMetadata(claims,q,{apply:req.url.endsWith('/metadata-apply'),previewKey:sessionKey}));
   if(req.url==='/_staging/catalog/publish-committed') return reply(200,await repository.publish(claims,q,{committedMedia:true,capsuleProofs:capsuleJobs??capsuleProofs}));
   if(req.url==='/_staging/catalog/sql-head'){
    if(Object.keys(q).some(key=>key!=='scope'))fail('INVALID_HEAD_REQUEST',422);
    const head=await repository.readPublicCatalog(claims,{scope:q.scope});
    return reply(200,{source:'authoritative-sql',head});
   }
   if(req.url==='/_staging/catalog/snapshot'){
    if(typeof q.snapshotId!=='string'||Object.keys(q).some(key=>!['scope','snapshotId'].includes(key)))fail('INVALID_SNAPSHOT_REQUEST',422);
    const snapshot=await repository.readPublicCatalog(claims,{scope:q.scope,snapshotId:q.snapshotId});
    return reply(200,{snapshot});
   }
   if(backupAction && backupActions.has(backupAction)) return reply(200,await backup.handle(claims,backupAction,q));
   if(adminAction) return reply(200,await adminV1.handle(claims,adminAction,q));
   if(adminRoutes.has(req.url)){
    return reply(200,req.url.endsWith('/overview') ? await admin.overview(claims,q)
     : await admin.setInstallation(claims,q));
   }
   if(packageMedia && packageMediaPath(req.url)) return reply(200,await packageMedia.handle(claims,req.url.split('/').at(-1),q));
   if(transferRoutes.has(req.url)){
    const result=req.url.endsWith('/admit') ? await packageGate.admit(claims,q)
     : req.url.endsWith('/file') ? await packageGate.authorizeFile(claims,q)
     : await packageGate.lookup(claims,q,{cancel:req.url.endsWith('/cancel')});
    return reply(200,result);
   }
   return reply(200,await repository.publish(claims,q));
  }catch(e){
   const status = Number.isInteger(e.status) && e.status >= 400 && e.status <= 599 ? e.status : 503;
   return reply(status,{error:/^[A-Z][A-Z0-9_]{2,70}$/.test(e.code??'') ? e.code : 'STAGING_UNAVAILABLE'});
  }
 };
}
function operatorBearer(req) {
 return req.headers.authorization?.match(/^Bearer ([A-Za-z0-9_.-]+)$/)?.[1];
}

function callMigrationOperator(req,operation) {
 if (req.headers['transfer-encoding'] || Number(req.headers['content-length'] ?? 0)!==0) {
  fail('INVALID_MIGRATION_REQUEST',422);
 }
 return operation(operatorBearer(req));
}

function listen(env,application) {
 const port=Number(env.PORT||3000);
 if(!Number.isSafeInteger(port)||port<1||port>65535)fail('INVALID_PORT');
 return createServer(application).listen(port,'0.0.0.0');
}

export async function start(env=process.env,{mvpBindings=null,onStartupPhase=()=>{}}={}) {
 if(env.P22_IAM_R1==='enabled'){
  onStartupPhase('R1_PROFILE');
  // Exclusive real R1 launch; never mount the legacy serving profile.
  if(env.P22_ENVIRONMENT!=='staging'||
   env.P22_STAGING_SYNTHETIC==='enabled'||env.P22_STAGING_GOOGLE==='enabled'||
   env.P22_E0_PROFILE||env.P22_DRIVE_BOOTSTRAP==='enabled'||env.P22_MIGRATION_MODE==='window'||
   env.P22_ADMIN_IAM_WRITES==='enabled')fail('IAM_R1_HOSTED_ADMISSION_REQUIRED');
  let expectedDatabase;
  try{const u=new URL(env.P22_STAGE26_DATABASE_URL);
   if(['postgres:','postgresql:'].includes(u.protocol))expectedDatabase=decodeURIComponent(u.pathname.slice(1));}catch{}
  if(!expectedDatabase)fail('STAGING_CONFIG_REQUIRED');
  onStartupPhase('R1_MODULES');
  const {Pool}=await import('pg');
  const {createHostedMvpRuntime}=await import('./research/iam/p22_iam_candidate.mjs');
  const pool=new Pool({connectionString:env.P22_STAGE26_DATABASE_URL,max:2,connectionTimeoutMillis:5000,idleTimeoutMillis:1000});
  try{
   // The ordinary compute entry uses protected deployment configuration.
   // Explicit internal bindings remain available to the controlled executor.
   onStartupPhase('R1_BINDINGS');
   if(mvpBindings===null){
    const {createHostedMvpBindings}=await import('./research/iam/mvp_host_bindings.mjs');
    mvpBindings=await createHostedMvpBindings(env,{pool,expectedDatabase});
   }
   onStartupPhase('R1_COMPOSE');
   const candidate=createHostedMvpRuntime(env,{...mvpBindings,pool,expectedDatabase});
   onStartupPhase('R1_ADMIT');
   await candidate.admit();
   onStartupPhase('R1_LISTEN');
   const server=listen(env,handler({iamR1:candidate}));
   const activationStop=new AbortController();
   // Provider health precedes confirmed delivery and user readiness.
   server.once('listening',()=>{
    void candidate.activateFirstStart(activationStop.signal).then(result=>{
     if(result==='HOLD')console.error('P22_FIRST_ACTIVATION_HOLD');
    }).catch(()=>console.error('P22_FIRST_ACTIVATION_HOLD'));
   });
   server.once('close',()=>{activationStop.abort();void pool.end();});
   return server;
  }catch(error){await pool.end();throw error;}
 }
 onStartupPhase('LEGACY');
 if(mvpBindings!==null||env.P22_IAM_R1!==undefined&&env.P22_IAM_R1!=='disabled')fail('IAM_R1_HOSTED_ADMISSION_REQUIRED');
 if (env.P22_E0_PROFILE && !isE0Profile(env)) fail('E0_WINDOW_CLOSED',403);
 if (isE0Profile(env)) {
  if (!e0RuntimeAllowed(env)) fail('E0_WINDOW_CLOSED',403);
  let database;
  try {
   const url=new URL(env.P22_STAGE26_DATABASE_URL);
   if (['postgres:','postgresql:'].includes(url.protocol)) database=decodeURIComponent(url.pathname.slice(1));
  } catch {}
  if (database!==e0Database) fail('SCHEMA_TARGET_MISMATCH');
  const {Pool}=await import('pg');
  const {PostgresRepository}=await import('./adapters/postgres.mjs');
  const pool=new Pool({connectionString:env.P22_STAGE26_DATABASE_URL,max:2,connectionTimeoutMillis:5000,idleTimeoutMillis:1000});
  const repository=new PostgresRepository(pool,{expectedDatabase:database});
  const operator=e0Operations({env,repository});
  const server=listen(env,handler({env:{P22_SERVICE_MODE:'MAINTENANCE'},repository,enabled:true,
   inspectE0:operator.inspect,applyMigration:operator.migrate}));
  server.once('close',()=>void pool.end());
  return server;
 }
 let repository,identityKey,sessionKey,verifyGoogleIdentity,driveSetup,rotationPin,pool,checkSchema;
 const synthetic=env.P22_STAGING_SYNTHETIC==='enabled';
 const google=env.P22_STAGING_GOOGLE==='enabled';
 if (synthetic && google) fail('IDENTITY_MODE_CONFLICT');
 const enabled=synthetic || google;
 const adminV1Enabled=enabled && env.P22_STAGING_ADMIN==='enabled' && env.P22_ADMIN_V1==='enabled';
 const driveDeadline=Number(env.P22_DRIVE_BOOTSTRAP_UNTIL_MS);
 const startupTime=Date.now();
 const configureDrive=env.P22_DRIVE_BOOTSTRAP==='enabled' &&
  Number.isSafeInteger(driveDeadline) && driveDeadline>startupTime && driveDeadline<=startupTime+driveBootstrapWindowMs;
 const pinWindow=enabled || configureDrive ? null : driveRotationPinWindow(env,startupTime);
 if (enabled || configureDrive || pinWindow) {
  if (env.P22_ENVIRONMENT!=='staging'||!env.P22_STAGE26_DATABASE_URL) fail('STAGING_CONFIG_REQUIRED');
  const {Pool}=await import('pg');
  pool=new Pool({connectionString:env.P22_STAGE26_DATABASE_URL,max:2,connectionTimeoutMillis:5000,idleTimeoutMillis:1000});
 }
 if(enabled){
  let expectedDatabase;
  try {
   const url=new URL(env.P22_STAGE26_DATABASE_URL);
   if (['postgres:','postgresql:'].includes(url.protocol)) expectedDatabase=decodeURIComponent(url.pathname.slice(1));
  } catch {}
  if (!expectedDatabase) fail('STAGING_CONFIG_REQUIRED');
  let ownerSubjects;
  const iamLookupKey=adminV1Enabled && env.P22_IAM_LOOKUP_KEY ? secret(env.P22_IAM_LOOKUP_KEY) : null;
  if (google) {
   const {createGoogleIdentityVerifier,parseOwnerSubjects} = await import('./adapters/google_identity.mjs');
   ownerSubjects = parseOwnerSubjects(env.P22_GOOGLE_OWNER_SUBJECTS);
   verifyGoogleIdentity = createGoogleIdentityVerifier({audience:env.P22_GOOGLE_WEB_AUDIENCE,includeVerifiedEmail:!!iamLookupKey});
   sessionKey = secret(env.P22_GOOGLE_SESSION_KEY);
  } else {
   identityKey=secret(env.P22_SYNTHETIC_IDENTITY_KEY);sessionKey=secret(env.P22_SYNTHETIC_SESSION_KEY);
   if(identityKey.equals(sessionKey))fail('DISTINCT_KEYS_REQUIRED');
   if(env.P22_SYNTHETIC_OWNER_SUBJECT!==undefined &&
      !/^synthetic-[a-z0-9-]{8,64}$/.test(env.P22_SYNTHETIC_OWNER_SUBJECT))fail('SYNTHETIC_OWNER_INVALID');
  }
  const {PostgresRepository}=await import('./adapters/postgres.mjs');
  repository=new PostgresRepository(pool,{
   googleAudience:google ? env.P22_GOOGLE_WEB_AUDIENCE : null, ownerSubjects,
   syntheticOwner:synthetic ? env.P22_SYNTHETIC_OWNER_SUBJECT : null,adminV1:adminV1Enabled,iamLookupKey,expectedDatabase});
  if(iamLookupKey?.equals(sessionKey)||iamLookupKey&&identityKey?.equals(iamLookupKey)) fail('DISTINCT_KEYS_REQUIRED');
  const packageAdmission=env.P22_PACKAGE_ADMISSION==='enabled';
  const packageMedia=packageAdmission && env.P22_PACKAGE_MEDIA==='enabled';
  const profile=schemaProfile({packageAdmission,packageMedia,driveVault:packageMedia,
   capsulesV2:env.P22_CAPSULE_V2==='enabled',adminV1:adminV1Enabled});
  // Probe once per process on authenticated admission. The synthetic migrate
  // window can bootstrap an empty target, and closed requests never wake SQL.
  let checked;
  checkSchema=()=>checked ??= probeSchema(pool,profile,{expectedDatabase}).then(observed=>{
   if (!observed.compatible) fail('SCHEMA_PROFILE_INCOMPATIBLE');
  }).catch(error=>{checked=undefined;throw error;});
  // Migrations are explicit, never run on startup or against a generic DATABASE_URL.
 }
 const applyMigration = synthetic && env.P22_MIGRATION_MODE === 'window'
  ? migrationOperation({
    repository, sha256:env.P22_MIGRATION_SHA256, until:Number(env.P22_MIGRATION_UNTIL),
    clock:() => Math.floor(Date.now()/1000),
    driveVault:env.P22_DRIVE_VAULT_MIGRATION==='enabled',
    packageAdmission:env.P22_PACKAGE_MIGRATION==='enabled',
    packageMedia:env.P22_PACKAGE_MEDIA_MIGRATION==='enabled',
    capsulesV2:env.P22_CAPSULE_V2_MIGRATION==='enabled',
    adminV1:env.P22_ADMIN_V1_MIGRATION==='enabled',
  })
  : null;
 if (pinWindow) {
  const vault=driveOAuthVault({pool,key:secret(env.P22_DRIVE_VAULT_KEY),
   clientId:env.P22_DRIVE_CLIENT_ID,folderId:env.P22_DRIVE_PROBE_FOLDER_ID});
  rotationPin=driveRotationPin(pinWindow,()=>vault.rotationFingerprint());
 }
 if (configureDrive) {
  const stagingOrigin=env.P22_DRIVE_ORIGIN ?? defaultDriveOrigin;
  if (!/^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(stagingOrigin)) {
   fail('DRIVE_SETUP_ORIGIN_REQUIRED');
  }
  if (synthetic || google) fail('DRIVE_BOOTSTRAP_REQUIRES_ISOLATED_WINDOW');
  const {
   P22_DRIVE_CLIENT_ID:clientId, P22_DRIVE_CLIENT_SECRET:clientSecret,
   P22_DRIVE_PROBE_FOLDER_ID:folderId, P22_DRIVE_PROBE_TECHNICAL_ID:technicalId,
   P22_DRIVE_OWNER_EMAIL:ownerEmail, P22_DRIVE_PICKER_APP_ID:appId,
  }=env;
  if (!/^[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(clientId ?? '') ||
      appId!=='48133443133' || clientId===env.P22_GOOGLE_WEB_AUDIENCE ||
      !clientId.startsWith(appId+'-') || !clientSecret ||
      !/^[A-Za-z0-9_-]{1,180}$/.test(technicalId ?? '') ||
      !/^[^@\s]+@[^@\s]+$/.test(ownerEmail ?? '')) fail('DRIVE_SETUP_CONFIG_REQUIRED');
  const vault=driveOAuthVault({pool,key:secret(env.P22_DRIVE_VAULT_KEY),clientId,folderId});
  const driveOwner=googleDriveOwner({clientId,clientSecret,folderId,technicalId,ownerEmail,
   redirectUri:stagingOrigin+driveSetupPath+'/callback'});
  driveSetup=driveOAuthBootstrap({origin:stagingOrigin,until:driveDeadline,
   appId,folderId,pickerKey:env.P22_DRIVE_PICKER_KEY,
   rotationExpected:env.P22_DRIVE_ROTATE_EXPECTED ?? null,google:driveOwner,vault,
   verifyRotatedGrant:async()=>{
    const stored=await vaultDriveCredential(vault,{clientId,clientSecret});
    await driveOwner.verifyFolder(await stored.accessToken(),stored.ownerPermissionId);
   }});
 }
 const packageGate=enabled && env.P22_PACKAGE_ADMISSION==='enabled' ? new PackageAdmission(repository,{requireCommittedMedia:env.P22_PACKAGE_MEDIA==='enabled'}) : null;
 let packageMedia,driveQuota,capsuleJobs,contentV2;
 const filesV2=env.P22_CAPSULE_V2==='enabled';
 if (filesV2 && (!packageGate || env.P22_PACKAGE_MEDIA!=='enabled')) fail('CAPSULE_CAPABILITY_REQUIRES_MEDIA');
 if (packageGate && env.P22_PACKAGE_MEDIA==='enabled') {
  const key=secret(env.P22_DRIVE_VAULT_KEY),clientId=env.P22_DRIVE_CLIENT_ID,folderId=env.P22_DRIVE_PROBE_FOLDER_ID;
  if (clientId===env.P22_GOOGLE_WEB_AUDIENCE || !/^48133443133-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(clientId ?? '') ||
      !env.P22_DRIVE_CLIENT_SECRET || !/^[A-Za-z0-9_-]{1,180}$/.test(folderId ?? '')) fail('DRIVE_GATEWAY_CONFIG_REQUIRED');
  const vault=driveOAuthVault({pool,key,clientId,folderId});
  let store;
  async function getStore() {
   return store ??= vaultDriveCredential(vault,{clientId,clientSecret:env.P22_DRIVE_CLIENT_SECRET})
    .then(credentials=>new DriveBinaryStore({folderId,...credentials}))
    .catch(error=>{store=undefined;throw error;});
  }
  packageMedia=new PackageMedia(packageGate,getStore,key);
  if (filesV2) {
   capsuleJobs=new CapsuleJobs(repository,getStore);
   contentV2=new ContentV2(repository,packageGate,getStore);
  }
  driveQuota=async()=> (await getStore()).storageQuota();
 }
 let backup;
 if (enabled && env.P22_BACKUP==='enabled') {
  const {createStagingBackup}=await import('./adapters/backup_runtime.mjs');
  backup=createStagingBackup(env,{pool,repository});
 }
 return listen(env,handler({
  repository,identityKey,sessionKey,verifyGoogleIdentity,applyMigration,driveSetup,rotationPin,driveProbe:driveProbeControl(env),enabled,env,checkSchema,
  admin:enabled && env.P22_STAGING_ADMIN==='enabled' ? new StagingAdmin(repository,{driveQuota}) : null,
  adminV1:adminV1Enabled ? new AdminV1(repository,{key:sessionKey,backup,driveQuota,
   driveBinding:driveQuota?digest(['storage-quota',env.P22_DRIVE_CLIENT_ID,env.P22_DRIVE_PROBE_FOLDER_ID]):null,
   eventsEnabled:env.P22_ADMIN_EVENTS==='enabled',iamWritesEnabled:env.P22_ADMIN_IAM_WRITES==='enabled'}) : null,
  packageGate,packageMedia,backup,capsuleJobs,contentV2,
  courses:packageMedia && env.P22_COURSES==='enabled' ? new CourseApi(repository,packageGate,{capsuleJobs,contentV2}) : null,
  syntheticUntil:synthetic ? Number(env.P22_MIGRATION_UNTIL) : null,
 }));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 let phase='ENTRY';
 start(process.env,{onStartupPhase:value=>{phase=value;}}).catch(error=>{console.error(startupFailure(phase,error));process.exitCode=1;});
}
