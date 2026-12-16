import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {digest} from '../../core/contracts.mjs';
import {schemaProfile,verifySchemaTarget} from '../../core/schema_profile.mjs';
// Existing accepted SQL pins (SOURCE_PIN before native first start).
const iamSql=Object.freeze([
 ['009_iam_trust_preview.sql','709a1e618372abfd6af45f15dacdae4e86ca041fdb7f5bd25ce2e842513035aa'],
 ['010_iam_cutover_preview.sql','8f94b3fae45d269c89e591317101136a118b656d88ae7c2094773f74ba4e49cc'],
 ['011_iam_operations_preview.sql','b3eb4dd54622f8b673a1b2c8ba62a4d72b43e9bb9933c77cbde16352212987be'],
 ['012_iam_auth_ephemeral_preview.sql','9a7222edaab566d602fde2c229ed3c4e3d6bab0c843a2a8f12f6426647afbf96']
]);
export async function readGreenfieldIamSql(){
 return Promise.all(iamSql.map(async ([file,sha])=>{
  const sql=await readFile(new URL('./'+file,import.meta.url));
  if(createHash('sha256').update(sql).digest('hex')!==sha)throw Error('SCHEMA_MANIFEST_MISMATCH');
  return sql.toString('utf8');
 }));
}
// Fixed initial profile. No billing or 013/014 activation in this target.
// Immutable first-install baseline. Later schema versions must not change its proof.
const baseV1Sql=Object.freeze([
 Object.freeze(['001_staging.sql','d0e5de993d31eae5539f01dfb208430ef6db957add85bb5e92d7fa1be6242e26']),
 Object.freeze(['003_installation_authority.sql','04c364a4f3a9f4144d5e94b1e241045acddf92719478f44118406e154fdd4a65']),
 Object.freeze(['004_drive_oauth_vault.sql','55504599efa6a8c6340a252333302d59785432a269c2365782c86b0c1b6303da']),
 Object.freeze(['005_package_admission.sql','b353fba4f572f9939d8e740a3877eff8c39c12a4f3a8190cec2b34784ed40a36']),
 Object.freeze(['006_package_media.sql','d05e2375f97095da2fa312a16e779389bb6a042151d126097b86241bb2afb9c4']),
 Object.freeze(['007_capsules_v2.sql','725c31c433482c302e084780a609c7d8e9b57221781883032c2504937b69af8d']),
 Object.freeze(['008_admin_v1.sql','536cff798e2c54e028f53f0f5a879ad57b1c29565dc28e81710b07e6592939fd'])
]);
export function greenfieldBaseProfile(){
 const current=schemaProfile({driveVault:true,packageAdmission:true,packageMedia:true,capsulesV2:true,adminV1:true});
 return baseV1Sql.map(([file,sha256])=>{
  const matches=current.filter(m=>m.file===file);
  if(matches.length!==1||matches[0].sha256!==sha256)throw Error('SCHEMA_BASELINE_V1_MISMATCH');
  return matches[0];
 });
}
const receiptKey='iam:greenfield-schema:v1';
const fields=['database','scope','epoch','targetRef','operationId','startupOperationId','installationAuthorizationRef','authorityDigest'];
const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,180}$/.test(x);
export function greenfieldReceipt(binding){
 if(!binding||Object.keys(binding).length!==fields.length||fields.some(k=>!Object.hasOwn(binding,k)||!id(binding[k]))||
  !/^[a-f0-9]{64}$/.test(binding.authorityDigest)||binding.operationId===binding.startupOperationId)
   throw Error('IAM_GREENFIELD_CONFIG');
 return {version:1,...Object.fromEntries(fields.map(k=>[k,binding[k]])),
  migrations:[...baseV1Sql.map(([file,sha256])=>({file,sha256})),
   ...iamSql.map(([file,sha256])=>({file,sha256}))]};
}
export async function saveGreenfieldReceipt(c,payload){
 const fingerprint=digest(payload);
 const r=await c.query('INSERT INTO p22_stage26.receipts(key,fingerprint,payload) VALUES($1,$2,$3) RETURNING fingerprint',[receiptKey,fingerprint,payload]);
 if(r.rows.length!==1||r.rows[0].fingerprint!==fingerprint)throw Error('IAM_GREENFIELD_RECEIPT_UNKNOWN');
}
// Read the actual committed DDL receipt, never accept an arbitrary caller
// reference. It is the only allowed infrastructure receipt in a virgin DB.
export async function readGreenfieldReceipt(c,expected,{activation=null}={}){
 const {rows}=await c.query('SELECT key,fingerprint,payload FROM p22_stage26.receipts ORDER BY key');
 const row=rows.find(x=>x.key===receiptKey);
 if(!row||rows.length!==(activation===null?1:2))throw Error('IAM_GREENFIELD_RECEIPT_REQUIRED');
 if(activation!==null){
  const m=rows.find(x=>x.key===activationKey);
  if(!m||m.fingerprint!==digest(activation)||digest(m.payload)!==digest(activation)||activation.state!=='STARTED')
   throw Error('IAM_FIRST_ACTIVATION_MISMATCH');
 }
 const p=row.payload;
 const canonical=greenfieldReceipt(Object.fromEntries(fields.map(k=>[k,p?.[k]])));
 if(row.fingerprint!==digest(canonical)||digest(p)!==digest(canonical)||
  Object.entries(expected).some(([k,value])=>!fields.includes(k)||p[k]!==value))throw Error('IAM_GREENFIELD_RECEIPT_MISMATCH');
 if(activation!==null)validateFirstActivationProof(activation.proof,Object.fromEntries(fields.map(k=>[k,canonical[k]])));
 return canonical;
}
// Before ANY DDL, under the same advisory lock and exact database check.
// An absent or empty namespace is allowed; an existing object of any kind
// (including non-table objects) is not. Never drop or upgrade a namespace.
export async function emptyGreenfieldNamespace(c){
 const {rows}=await c.query(`SELECT EXISTS (
  SELECT 1 FROM pg_catalog.pg_namespace n JOIN pg_catalog.pg_depend d
   ON d.refclassid='pg_catalog.pg_namespace'::regclass AND d.refobjid=n.oid
   WHERE n.nspname='p22_stage26'
  UNION ALL SELECT 1 FROM pg_catalog.pg_class r JOIN pg_catalog.pg_namespace n ON n.oid=r.relnamespace
   WHERE n.nspname='p22_stage26'
 ) AS occupied`);
 if(rows.length!==1||typeof rows[0].occupied!=='boolean')throw Error('IAM_GREENFIELD_INVENTORY');
 return !rows[0].occupied;
}
// Read-only detection on Compute start. A nonempty namespace is never
// upgraded by this path. The transaction in migrate repeats the empty check.
export async function prepareNativeFirstStart({repository,expectedDatabase,operationId,qualify}){
 if(operationId===null)return false;
 if(!id(operationId)||!id(expectedDatabase)||typeof qualify!=='function')throw Error('IAM_GREENFIELD_CONFIG');
 const empty=await repository.transaction(async c=>{
  await verifySchemaTarget(c,expectedDatabase);return emptyGreenfieldNamespace(c);
 },{readOnly:true,applyFailureInjection:false});
 if(!empty)return false;
 await qualify(operationId,{prepare:true});return true;
}
export async function assertGreenfieldTriggers(c){
 const {rows}=await c.query(`SELECT c.relname AS relation,t.tgname AS name,p.proname AS function
 FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid=t.tgrelid
 JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
 JOIN pg_catalog.pg_proc p ON p.oid=t.tgfoid
 JOIN pg_catalog.pg_namespace pn ON pn.oid=p.pronamespace
 WHERE n.nspname='p22_stage26' AND pn.nspname=n.nspname AND NOT t.tgisinternal AND t.tgenabled IN ('O','A')
 AND t.tgname IN ('p22_stage26_immutable','iam_keep_product') ORDER BY t.tgname`);
 const expected=[['iam_installation_identity','iam_keep_product','iam_keep_product'],['snapshots','p22_stage26_immutable','prevent_snapshot_mutation']];
 if(JSON.stringify(rows.map(r=>[r.relation,r.name,r.function]))!==JSON.stringify(expected))throw Error('IAM_GREENFIELD_TRIGGER_MISMATCH');
 return true;
}
// Exact selected existing target tables, no migration or deletion here.
// Native Compute applies pinned SQL first. This checks actual empty
// product/identity state, not a claim that the old database never had users.
const required=[
 'identities','authority','installations','sessions','snapshots','heads','receipts','outbox','installation_security','drive_oauth_vault',
 'package_admissions','package_media','published_media','catalog_media_revisions','capsule_proof_jobs','v2_blobs','v2_meta','v2_blob_refs','v2_plans',
 'admin_tracking','admin_drive_observations','admin_accounts','admin_account_rollups','admin_transfer_facts','admin_programs',
 'admin_program_releases','admin_rating_epochs','admin_install_releases','admin_program_installs','admin_rating_events','admin_rating_votes',
 'admin_contact_events','admin_contact_ack','admin_rate','admin_incidents','admin_incident_ack',
 'iam_installation_identity','iam_trust_links','iam_user_security','iam_session_families','iam_policy_versions','iam_security_events',
 'iam_security_state','iam_enrollment_challenges','iam_resume_challenges','iam_access_bindings','iam_legacy_installation_claims',
 'iam_download_bindings','iam_content_denials','iam_stepup_challenges','iam_rate_windows'];
export async function assertVirginTarget(c,{nativeReceipt=null,activation=null}={}){
 if(activation!==null&&nativeReceipt===null)throw Error('IAM_FIRST_ACTIVATION_MISMATCH');
 if(nativeReceipt!==null)await readGreenfieldReceipt(c,Object.fromEntries(fields.map(k=>[k,nativeReceipt[k]])),{activation});
 const tables=(await c.query("SELECT tablename FROM pg_tables WHERE schemaname='p22_stage26' ORDER BY tablename")).rows.map(x=>x.tablename);
 const allowed=new Set([...required,'billing_cache']);
 if(tables.length!==new Set(tables).size||required.some(t=>!tables.includes(t))||tables.some(t=>!allowed.has(t)))throw Error('IAM_GREENFIELD_INVENTORY');
 // Vault is protected infrastructure configuration, not migrated user data.
 // The singleton and optional canonical admin-tracking seed are the only
 // product-state exceptions; neither can authorize an old user.
 for(const t of tables){
  if(['drive_oauth_vault','iam_security_state','admin_tracking'].includes(t)||t==='receipts'&&nativeReceipt!==null)continue;
  if((await c.query('SELECT 1 FROM p22_stage26.'+t+' LIMIT 1')).rows.length)throw Error('IAM_GREENFIELD_NOT_VIRGIN');
 }
 const tracking=(await c.query('SELECT scope,started_ms FROM p22_stage26.admin_tracking')).rows;
 if(tracking.length>1||tracking.some(r=>r.scope!=='client:public'||!/^([1-9][0-9]{0,18})$/.test(String(r.started_ms))))throw Error('IAM_GREENFIELD_NOT_VIRGIN');
 const state=(await c.query("SELECT scope,revision,recovery_status FROM p22_stage26.iam_security_state")).rows;
 if(state.length!==1||state[0].scope!=='global'||String(state[0].revision)!=='0'||state[0].recovery_status!=='QUARANTINED')throw Error('IAM_GREENFIELD_NOT_VIRGIN');
 return true;
}
export function assertVirginAuthority(current,ownerSubject){
 const r=current?.record,a=r?.authority,o=a?.accounts?.[0];
 if(r?.sequence!==1||r.previous!=='0'.repeat(64)||a?.securityRevision!=='0'||a?.accounts?.length!==1||
  a.installations.length||a.links.length||o.subject!==ownerSubject||o.issuer!=='https://accounts.google.com'||
  o.role!=='OWNER'||o.blocked||o.roleVersion!==1||o.userGeneration!=='1')throw Error('IAM_GREENFIELD_AUTHORITY');
 return true;
}

 // Single durable reservation for the already authorized installation.
 // It is intentionally not an automatic replay queue.
 const activationKey='iam:first-activation:v1';
 const proofKeys=['state','version','targetRef','scope','epoch','operationId','commitSha','authorityDigest','deliveryEvidenceRef','installationAuthorizationRef','database','startupOperationId','startupReceiptId','initializeOperationId','deployReceiptId','principal'];
 const exact=(v,k)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.hasOwn(v,x));
 const sha=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
 const git=x=>typeof x==='string'&&/^[a-f0-9]{40}$/.test(x);
 export function validateFirstActivationProof(p,expected={}){
  if(!exact(p,proofKeys)||p.state!=='AUTHORIZED'||p.version!==1||!git(p.commitSha)||!sha(p.authorityDigest)||
   !proofKeys.filter(k=>!['state','version','commitSha','authorityDigest'].includes(k)).every(k=>id(p[k]))||
   p.startupReceiptId!==p.startupOperationId||new Set([p.operationId,p.startupOperationId,p.initializeOperationId]).size!==3||
   !/^initialize-[a-f0-9]{64}$/.test(p.initializeOperationId)||
   Object.entries(expected).some(([k,v])=>!proofKeys.includes(k)||p[k]!==v))
   throw Error('IAM_FIRST_ACTIVATION_MISMATCH');
  return p;
 }
 export async function readFirstActivation(c){
  const {rows}=await c.query('SELECT fingerprint,payload FROM p22_stage26.receipts WHERE key=$1',[activationKey]);
  if(!rows.length)return null;
  const r=rows[0],m=r?.payload;
  if(rows.length!==1||!exact(m,['version','state','proof'])||m.version!==1||!['STARTED','COMPLETE'].includes(m.state)||
   r.fingerprint!==digest(m))throw Error('IAM_FIRST_ACTIVATION_MISMATCH');
  validateFirstActivationProof(m.proof);return m;
 }
 export async function reserveFirstActivation(c,proof){
  validateFirstActivationProof(proof);
  const security=(await c.query("SELECT revision,recovery_status FROM p22_stage26.iam_security_state WHERE scope='global' FOR UPDATE")).rows;
  if(security.length!==1||security[0].recovery_status!=='QUARANTINED'||String(security[0].revision)!=='0')return null;
  if(await readFirstActivation(c)!==null)return null;
  const nativeReceipt=await readGreenfieldReceipt(c,Object.fromEntries(fields.map(k=>[k,proof[k]])));
  await assertVirginTarget(c,{nativeReceipt});await assertGreenfieldTriggers(c);
  const m={version:1,state:'STARTED',proof},fingerprint=digest(m);
  const result=await c.query('INSERT INTO p22_stage26.receipts(key,fingerprint,payload) VALUES($1,$2,$3) RETURNING fingerprint',[activationKey,fingerprint,m]);
  if(result.rows.length!==1||result.rows[0].fingerprint!==fingerprint)throw Error('IAM_FIRST_ACTIVATION_WRITE_UNKNOWN');
  return m;
 }
 // Invoked only inside the same locked SQL transaction that publishes OPEN.
 // Ordinary auto-enrollment has a different owner and cannot complete this.
 export async function completeFirstActivation(c,owner,head){
  const m=await readFirstActivation(c);
  if(!m||m.proof.initializeOperationId!==owner)return;
  if(m.state!=='STARTED'||head.sequence!==1||head.scope!==m.proof.scope||head.epoch!==m.proof.epoch||
   head.digest!==m.proof.authorityDigest)throw Error('IAM_FIRST_ACTIVATION_MISMATCH');
  const next={...m,state:'COMPLETE'},fingerprint=digest(next);
  const result=await c.query('UPDATE p22_stage26.receipts SET fingerprint=$2,payload=$3 WHERE key=$1 AND fingerprint=$4 RETURNING fingerprint',
   [activationKey,fingerprint,next,digest(m)]);
  if(result.rows.length!==1||result.rows[0].fingerprint!==fingerprint)throw Error('IAM_FIRST_ACTIVATION_WRITE_UNKNOWN');
 }
 // Poll only read-only delivery evidence. Never retry a mutation whose
 // reservation/claim may have committed; resume only exact owned CLOSED or
 // OPENING with independently settled initialization.
 export async function continueFirstActivation({inspect,readMarker,readReceipt,readApproval,reserve,initialize,verifyInitialized,open,reconcileOpen,readiness}){
  let local=await inspect(),m=await readMarker();
  if(m?.state==='COMPLETE')return 'COMPLETE';
  if(!m){
   if(local.state!=='QUARANTINED'||local.initialized)return 'SKIP';
   const receipt=await readReceipt();
   const proof=await readApproval(receipt);
   if(proof===null)return 'WAIT';
   m=await reserve(proof);
   if(!m)return 'WAIT';
   await initialize(m);
   local=await inspect();
  }else if(local.state==='QUARANTINED'||!local.initialized)return 'HOLD';
  const owner=m.proof.initializeOperationId;
  if(local.autoOwner!==owner||!['CLOSED','OPENING'].includes(local.state))return 'SKIP';
  await verifyInitialized(m,local.head);
  if(local.state==='CLOSED'){
   try{await open(owner);}catch(e){
    const observed=await inspect();
    if(observed.state!=='OPENING'||observed.autoOwner!==owner)throw e;
    await reconcileOpen(owner);
   }
  }else await reconcileOpen(owner);
  return await readiness()?'COMPLETE':'HOLD';
 }
