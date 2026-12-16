// Stage1 DIRECT-P22: existing PostgreSQL migrator, real Docs reader and IAM.
// No GAS7 RPC, claim, delivery receipt, workload credential or activation gate.
import {PostgresRepository} from '../../adapters/postgres.mjs';
import {verifySchemaTarget} from '../../core/schema_profile.mjs';
import {digest} from '../../core/contracts.mjs';
import {secret} from '../../core/security.mjs';
import {parseOwnerSubjects} from '../../adapters/google_identity.mjs';
import {createStagingMediaConfig} from '../../adapters/backup_runtime.mjs';
import {createGas7AuthorityReader} from './gas7_authority_reader.mjs';
import {createGas7R1Bindings} from './gas7_r1_bindings.mjs';
import {createDirectAuthority,checkDirectHead} from './direct_authority.mjs';
import {createStrictIamHandler} from './strict_runtime.mjs';
import {assertR1Inventory} from './p22_iam_candidate.mjs';
import {advanceDirectSchema} from './direct_schema_updates.mjs';
import {emptyGreenfieldNamespace,greenfieldReceipt,assertVirginTarget,assertGreenfieldTriggers} from './greenfield_target.mjs';
const key='iam:direct-registry:v1',schemaKey='iam:greenfield-schema:v1';
const err=code=>{throw Error(code);};
const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x);
export function createDirectP22Runtime(env,{pool,expectedDatabase,authorityConfig,runtime}){
 if(env.P22_ENVIRONMENT!=='staging'||env.P22_BACKUP!=='disabled'||!id(expectedDatabase)||!runtime||
    authorityConfig?.documentId!=='1CoUcj9w8ckWN7CvphAKUH0Zi-PTUhk7G7zoyQuH0jN4'||!id(authorityConfig.targetRef))err('IAM_DIRECT_CONFIG');
 const {scope,epoch,targetRef}=authorityConfig;
 const ownerSubjects=[...parseOwnerSubjects(env.P22_GOOGLE_OWNER_SUBJECTS)];
 if(ownerSubjects.length!==1)err('IAM_DIRECT_CONFIG');
 const ownerSubject=ownerSubjects[0];
 const reader=createGas7AuthorityReader({...authorityConfig,...createGas7R1Bindings(ownerSubject),direct:true});
 const db=new PostgresRepository(pool,{expectedDatabase,clock:runtime.clock});
 const repository={transaction:(fn,options)=>db.transaction(async c=>{
  await verifySchemaTarget(c,expectedDatabase);return fn(c);
 },options)};
 const expected={database:expectedDatabase,scope,epoch,targetRef};
 const transaction=(fn,readOnly=false)=>repository.transaction(fn,{readOnly,applyFailureInjection:false});
 const readRow=async(c,k,lock=false)=>(await c.query('SELECT fingerprint,payload FROM p22_stage26.receipts WHERE key=$1'+(lock?' FOR UPDATE':''),[k])).rows;
 function schemaProof(rows){
  if(rows.length!==1)err('IAM_DIRECT_SCHEMA_REQUIRED');
  const p=rows[0].payload;
  const canonical=greenfieldReceipt(Object.fromEntries(['database','scope','epoch','targetRef','operationId','startupOperationId','installationAuthorizationRef','authorityDigest'].map(k=>[k,p?.[k]])));
  if(rows[0].fingerprint!==digest(canonical)||digest(p)!==digest(canonical)||
     Object.entries(expected).some(([k,v])=>p[k]!==v))err('IAM_DIRECT_SCHEMA_REQUIRED');
  return canonical;
 }
 async function state(c,lock=false){
  const rows=(await c.query("SELECT revision,recovery_status FROM p22_stage26.iam_security_state WHERE scope='global'"+(lock?' FOR UPDATE':''))).rows;
  if(rows.length!==1)err('IAM_DIRECT_DB_STATE');return rows[0];
 }
 function floor(rows){
  const row=rows[0],p=row?.payload;
  if(rows.length!==1||p?.version!==1||p.database!==expectedDatabase||p.targetRef!==targetRef||
     p.head?.scope!==scope||p.head?.epoch!==epoch||row.fingerprint!==digest(p))err('IAM_DIRECT_REGISTRY_CONFLICT');
  return p;
 }
 const payload=head=>({version:1,database:expectedDatabase,targetRef,head});
 async function save(c,head,initial){
  const p=payload(head),hash=digest(p);
  const q=await c.query(initial?'INSERT INTO p22_stage26.receipts(key,fingerprint,payload) VALUES($1,$2,$3) RETURNING fingerprint':
   'UPDATE p22_stage26.receipts SET fingerprint=$2,payload=$3 WHERE key=$1 RETURNING fingerprint',[key,hash,p]);
  if(q.rows.length!==1||q.rows[0].fingerprint!==hash)err('IAM_DIRECT_REGISTRY_CONFLICT');
 }
 async function acceptHead(head,previous){
  return transaction(async c=>{
   if((await state(c,true)).recovery_status!=='READY')err('IAM_RECOVERY_CLOSED');
   const prior=floor(await readRow(c,key,true));
   if(checkDirectHead(prior.head,head,previous))await save(c,head,false);
  });
 }
 function checkOwner(snapshot){
  const a=snapshot.record.authority.accounts.filter(x=>x.role==='OWNER');
  if(a.length!==1||a[0].subject!==ownerSubject||a[0].blocked)err('IAM_DIRECT_OWNER_DENIED');
 }
 const directAuthority=createDirectAuthority({reader,acceptHead,ownerSubject});
 const config=createStagingMediaConfig(env,{pool});
 const applicationConfig={store:config.sourceStore,mediaKey:secret(env.P22_DRIVE_VAULT_KEY),
  eventsEnabled:env.P22_ADMIN_EVENTS==='enabled',driveQuota:async()=> (await config.sourceStore()).storageQuota(),
  driveBinding:digest(['storage-quota',env.P22_DRIVE_CLIENT_ID,env.P22_DRIVE_PROBE_FOLDER_ID])};
 const strict=createStrictIamHandler({...runtime,repository,environment:env.P22_ENVIRONMENT,googleAudience:env.P22_GOOGLE_WEB_AUDIENCE,
  ownerSubjects,legacySessionKey:null,enabled:true,allowNew:true,adminEnabled:true,applicationConfig,directAuthority});
 let admitted=false;
 async function admit(){
  admitted=false;
  const snapshot=await reader.readCurrent();checkOwner(snapshot);
  const empty=await transaction(c=>emptyGreenfieldNamespace(c),true);
  if(empty){
   // Deterministic local schema provenance only, not a permission from GAS7.
   const tag=digest(expected).slice(0,40);
   await db.migrate({greenfield:{...expected,operationId:'direct-'+tag,startupOperationId:'schema-'+tag,
     installationAuthorizationRef:'direct-p22',authorityDigest:snapshot.head.digest}});
  }
  await transaction(async c=>{
   await c.query('SELECT pg_advisory_xact_lock(2726001)');
   await assertR1Inventory(c);await assertGreenfieldTriggers(c);
   const receipt=schemaProof(await readRow(c,schemaKey)),s=await state(c,true),rows=await readRow(c,key,true);
   if(s.recovery_status==='QUARANTINED'){
    // Adopt only exact virgin committed schema; any unexpected activation,
    // users or receipts HOLD. Never delete or reset a previous database.
    if(rows.length||String(s.revision)!=='0'||receipt.authorityDigest!==snapshot.head.digest)err('IAM_DIRECT_DB_STATE');
    await assertVirginTarget(c,{nativeReceipt:receipt});
    await save(c,snapshot.head,true);
    const q=await c.query("UPDATE p22_stage26.iam_security_state SET recovery_status='READY',updated_at=CURRENT_TIMESTAMP WHERE scope='global' AND revision=0 AND recovery_status='QUARANTINED' RETURNING revision");
    if(q.rows.length!==1||String(q.rows[0].revision)!=='0')err('IAM_DIRECT_DB_STATE');
   }else if(s.recovery_status==='READY'){
    // Only a previously admitted DIRECT database may resume automatically.
    const prior=floor(rows);if(checkDirectHead(prior.head,snapshot.head,snapshot.record.previous))await save(c,snapshot.head,false);
   }else err('IAM_DIRECT_DB_STATE');
   await advanceDirectSchema(c,receipt);
  });
  admitted=true;
 }
 async function readiness(){try{
  if(!admitted)return false;
  return await directAuthority.withCurrent({kind:'readiness'},async()=>true);
 }catch{return false;}}
 function http(req,res){if(!admitted){res.writeHead(503,{'Content-Type':'application/json','Cache-Control':'no-store'});return res.end('{"error":"IAM_RECOVERY_CLOSED"}');}return strict(req,res);}
 return Object.freeze({admit,readiness,http,backupMode:'DEFERRED',direct:true});
}
