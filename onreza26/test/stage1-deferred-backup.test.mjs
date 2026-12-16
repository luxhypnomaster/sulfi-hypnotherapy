// Isolated composition tests: exercise the exact source functions with
// explicit fake Google/SQL ports, never production credentials or network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const source=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
function stage1Cases(load){
 const ok=(x,m='assertion')=>{if(!x)throw Error(m)};
 const eq=(a,b)=>ok(a===b,'expected '+b+' got '+a);
 const reject=async(fn,code)=>{let e;try{await fn()}catch(x){e=x}eq(e?.message,code)};
 const err=c=>{throw Error(c)},key=x=>({id:x,equals:y=>y?.id===x});
 const secret=x=>{if(!x)err('SECRET_REQUIRED');return key(x)};
 const profile={version:1,database:'fixture_db',scope:'fixture-scope',epoch:'fixture-epoch',audience:'fixture-aud',endpoint:'https://script.google.com/macros/s/fixture/exec',targetRef:'fixture-target',readerSubject:'reader',machineSubject:'machine',machineAudience:'fixture-machine',buildPolicy:{},ratePolicies:{},javaPath:'/fixture/vendor/iam-attestation/jre/bin/java',classpath:'/fixture/vendor/iam-attestation/lib/*'};
 const env={P22_ENVIRONMENT:'staging',P22_BACKUP:'disabled',P22_MVP_PROFILE_JSON:JSON.stringify(profile),P22_GOOGLE_OWNER_SUBJECTS:'["owner"]',P22_GAS7_READER_CREDENTIAL_JSON:'{"type":"service_account"}',P22_GAS7_WORKLOAD_CREDENTIAL_JSON:'{}',P22_IAM_R1_SESSION_KEY:'session',P22_IAM_R1_RATE_KEY:'rate',P22_DRIVE_VAULT_KEY:'vault',P22_DRIVE_PROBE_FOLDER_ID:'media-folder',P22_DRIVE_CLIENT_ID:'48133443133-fixture.apps.googleusercontent.com',P22_DRIVE_CLIENT_SECRET:'fixture-secret',P22_GOOGLE_WEB_AUDIENCE:'web-audience'};
 let attestation=0,backupConstructed=0,mediaReads=0,workloadConstructed=0;
 class GoogleAuth{async getClient(){return {getAccessToken:async()=>({token:'reader-token'})}}async getIdTokenClient(){workloadConstructed++;return {idTokenProvider:{fetchIdToken:async()=> 'machine-token'}}}}
 class OAuth2Client{async getTokenInfo(){return {aud:'reader',azp:'reader',sub:'reader',scopes:['https://www.googleapis.com/auth/documents.readonly']}}async verifyIdToken(){const now=Math.floor(Date.now()/1000);return {getPayload:()=>({iss:'https://accounts.google.com',sub:'machine',aud:'fixture-machine',email_verified:true,email:'fixture@example.invalid',iat:now,exp:now+60})}}}
 const host=load('research/iam/mvp_host_bindings.mjs','createHostedMvpBindings',{GoogleAuth,OAuth2Client,isIP:()=>true,isAbsolute:x=>typeof x==='string'&&x.startsWith('/'),verifyPackagedAttestationPaths:async()=>{attestation++},packagedAttestationPaths:()=>({javaPath:'/actual/dist/vendor/iam-attestation/jre/bin/java',classpath:'/actual/dist/vendor/iam-attestation/lib/*'}),createStagingBackupConfig:()=>{backupConstructed++;err('BACKUP_CALLED')},parseOwnerSubjects:JSON.parse,secret});
 class DriveBinaryStore{constructor(config){this.folderId=config.folderId}}
 const media=load('adapters/backup_runtime.mjs','createStagingMediaConfig',{DriveBinaryStore,driveOAuthVault:()=>({}),vaultDriveCredential:async()=>{mediaReads++;return {token:'fixture'}},secret,fail:err});
 function candidate(mode='GREENFIELD',opts={}){
  const events=[];let normalReady=false;
  class PostgresRepository{constructor(){}async transaction(fn,options){events.push('sql:'+String(options?.readOnly===true));return fn({query:async sql=>({rows:sql.includes('pg_tables')||sql.includes('information_schema.columns')?[]:[{recovery_status:'QUARANTINED'}]})})}async migrate(){events.push('migrate')}}
  const head={scope:profile.scope,epoch:profile.epoch,digest:'a'.repeat(64)};
  const authority={withCurrent:async(p,fn)=>{events.push('fence:'+p.kind);return fn()},currentHead:()=>head,assertGrant(){},admitEnrollment(){},enrollmentDevice(){},offerEnrollment(){},readFloor:async()=>({})};
  const normalPlane={readiness:async()=>normalReady,assertClosed:async()=>{}};
  const binding={readStartupBackup:async()=>({mode,database:profile.database,targetRef:profile.targetRef,operationId:'fixture-deploy',startupOperationId:'fixture-startup',installationAuthorizationRef:'fixture-proof'}),releaseDraft(){},publishReleaseArchive(){}};
  const noop=class{};
  const make=load('research/iam/p22_iam_candidate.mjs','createP22MvpCandidate',{contract:{migrations:[]},PostgresRepository,trackGas7Transaction:fn=>fn(()=>{}),createStrictIamHandler:o=>{ok(o.applicationConfig.releasePrepare===null);return async(req,res)=>{events.push('strict');res.end('ordinary')}},AndroidBuildPolicy:class{assertCurrent(){}},RenewableCatalogRepository:noop,RenewableTokenCodec:noop,BackupService:class{constructor(){err('BACKUP_CALLED')}},verifySchemaTarget:async()=>{events.push('database')},assertVirginAuthority:()=>{events.push('virgin-authority')},assertVirginTarget:async()=>{events.push('virgin-target')},assertGreenfieldTriggers:async()=>{events.push('triggers')},greenfieldReceipt:v=>v,readGreenfieldReceipt:async()=>({}),readFirstActivation:async()=>null,prepareNativeFirstStart:async({qualify})=>qualify('fixture-startup',{prepare:true})});
  // The fake SQL answers only the expected synthetic inventory and state reads.
  const instance=make({pool:{connect(){}},expectedDatabase:profile.database,scope:profile.scope,epoch:profile.epoch,authority,verifyStartup:null,runtime:{ownerSubjects:['owner']},applicationConfig:{store:()=>{}},backupConfig:null,backupDeferred:true,releaseBinding:binding,normalPlane,privateControl:{},firstStartOperationId:'fixture-startup',...opts});
  return {instance,events,setReady:()=>{normalReady=true}};
 }
 const cases=[],test=(name,fn)=>cases.push({name,fn});
 test('host stage1 uses real credential validation and two auth keys, no archive config',async()=>{const v=await host(env,{pool:{},expectedDatabase:profile.database});eq(v.verifyStartup,null);eq(v.publishArchive,null);eq(v.verifyArchive,null);eq(v.runtime.sessionKey.id,'session');eq(v.runtime.rateKey.id,'rate');eq(attestation,1);eq(backupConstructed,0);eq(await v.authorityConfig.readAccessToken(),'reader-token');eq(await v.authorityConfig.effect.readCredential(),'machine-token')});
 test('auth key conflict and missing key fail closed',async()=>{for(const opts of [{P22_IAM_R1_SESSION_KEY:'rate'},{P22_IAM_R1_SESSION_KEY:'vault'}])await reject(()=>host({...env,...opts},{pool:{},expectedDatabase:profile.database}),'IAM_MVP_DISTINCT_KEYS_REQUIRED');await reject(()=>host({...env,P22_IAM_R1_SESSION_KEY:''},{pool:{},expectedDatabase:profile.database}),'SECRET_REQUIRED')});
 test('missing or unknown backup mode is rejected; enabled mode still calls real backup adapter',async()=>{for(const mode of [undefined,'unknown'])await reject(()=>host({...env,P22_BACKUP:mode},{pool:{},expectedDatabase:profile.database}),'IAM_MVP_BACKUP_MODE_REQUIRED');await reject(()=>host({...env,P22_BACKUP:'enabled',P22_BACKUP_PRIVATE_FOLDER_ID:'1WwvrZWNmldIB6zQG67cVxdxH4B-_-_gc'},{pool:{},expectedDatabase:profile.database}),'BACKUP_CALLED')});
 test('media vault remains required and lazy without backup materials',async()=>{const v=media(env,{pool:{}});eq(mediaReads,0);eq((await v.sourceStore()).folderId,'media-folder');eq(mediaReads,1);eq((await v.sourceStore()).folderId,'media-folder');eq(mediaReads,1);await reject(()=>media({...env,P22_DRIVE_CLIENT_SECRET:''},{pool:{}}),'STAGING_MEDIA_CONFIG')});
 test('deferred operations deny without invoking auth effect or backup',async()=>{const {instance,events}=candidate();eq(instance.backupMode,'DEFERRED');await reject(()=>instance.backupOperation({action:'create'}),'P22_STAGE2_DEFERRED');let status,body;await instance.http({url:'/_iam/r1/p22/admin/release-prepare'},{writeHead:s=>status=s,end:b=>body=b});eq(status,503);eq(JSON.parse(body).error,'P22_STAGE2_DEFERRED');eq(events.length,0);eq(await instance.readiness(),false)});
 test('disabled mode cannot be used without first-install pin or with fake startup proof',async()=>{await reject(()=>candidate('GREENFIELD',{firstStartOperationId:null}),'IAM_MVP_CANDIDATE_CONFIG');await reject(()=>candidate('GREENFIELD',{verifyStartup:async()=>({verified:true})}),'IAM_MVP_CANDIDATE_CONFIG')});
 test('greenfield migration and committed readback remain required; readiness follows normal-plane gate',async()=>{const {instance,events,setReady}=candidate();eq((await instance.admit()).status,'MVP_CONFIGURED');for(const name of ['fence:startup','virgin-authority','migrate','database','virgin-target','triggers','sql:true'])ok(events.includes(name),name);eq(await instance.readiness(),false);setReady();eq(await instance.readiness(),true);let body;await instance.http({url:'/_iam/r1/enroll/issue'},{end:b=>body=b});eq(body,'ordinary');eq(events.at(-1),'strict')});
 test('non-greenfield startup is not admitted',async()=>{const {instance,events}=candidate('PROTECTED');await reject(()=>instance.admit(),'IAM_GREENFIELD_ADMISSION_REQUIRED');ok(!events.includes('migrate'));eq(await instance.readiness(),false)});
 test('DIRECT ignores obsolete GAS7 workload and uses actual packaged paths',async()=>{const before=workloadConstructed;const {endpoint,machineSubject,machineAudience,javaPath,classpath,...directProfile}=profile;const v=await host({...env,P22_MVP_PROFILE_JSON:JSON.stringify(directProfile),P22_GAS7_WORKLOAD_CREDENTIAL_JSON:undefined},{pool:{},expectedDatabase:profile.database,direct:true});eq(workloadConstructed,before);eq(v.authorityConfig.effect,undefined);eq(v.authorityConfig.targetRef,profile.targetRef);eq(v.runtime.javaPath,'/actual/dist/vendor/iam-attestation/jre/bin/java');eq(await v.authorityConfig.readAccessToken(),'reader-token')});
 return cases;
}
function load(path,name,deps){
 let body=source(path).replace(/^import .*$/gm,'').replace(/^export /gm,'');
 return Function(...Object.keys(deps),body+'\nreturn '+name+';')(...Object.values(deps));
}
test('stage1 deferred backup composition',async t=>{for(const c of stage1Cases(load))await t.test(c.name,c.fn)});
