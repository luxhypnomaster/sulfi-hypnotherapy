import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {digest} from '../core/contracts.mjs';
import {fail} from '../core/security.mjs';
import manifest from '../core/schema_manifest.json' with {type:'json'};
import {schemaInventorySql,compareSchema} from '../core/schema_profile.mjs';

const schema = 'p22_stage26';
const migrations = {
 '001': ['001_staging.sql',['identities','authority','installations','sessions','snapshots','heads','receipts','outbox']],
 '002': ['002_billing_cache.sql',['billing_cache']],
 '003': ['003_installation_authority.sql',['installation_security']],
 '005': ['005_package_admission.sql',['package_admissions']],
 '006': ['006_package_media.sql',['package_media','published_media','catalog_media_revisions']],
 '007': ['007_capsules_v2.sql',['capsule_proof_jobs','v2_blobs','v2_meta','v2_blob_refs','v2_plans']],
 '008': ['008_admin_v1.sql',['admin_tracking','admin_drive_observations','admin_accounts','admin_account_rollups','admin_transfer_facts','admin_programs',
  'admin_program_releases','admin_rating_epochs','admin_install_releases','admin_program_installs','admin_rating_events',
  'admin_rating_votes','admin_contact_events','admin_contact_ack','admin_rate','admin_incidents','admin_incident_ack']],
};
const excluded = new Set(['drive_oauth_vault']);
const mandatory = new Set(['001','003']);
export const securityTables = ['identities','authority','installations','installation_security'];
const sha = value => createHash('sha256').update(value).digest('hex');
const maxRows = 250000;
const maxBytes = 32 * 1024 * 1024;

// Product admission is private configuration, never an HTTP request option.
// Keep archived migration IDs, IAM hashes and securityDigest independent.
const iamIds=Object.freeze(['009','010','011','012']);
export function productArchiveProfile(products=null) {
 if(products===null)return [];
 if(!products||Object.getPrototypeOf(products)!==Object.prototype||
    Object.keys(products).some(k=>!['productRatings','productDiary'].includes(k))||
    Object.values(products).some(v=>typeof v!=='boolean'))fail('BACKUP_PRODUCT_PROFILE_INVALID',422);
 const ids=[...(products.productRatings===true?['013']:[]),...(products.productDiary===true?['014']:[])];
 const selected=manifest.productMigrations.filter(m=>ids.includes(m.id));
 if(JSON.stringify(selected.map(m=>m.id))!==JSON.stringify(ids))fail('BACKUP_PRODUCT_PROFILE_INVALID',422);
 return selected;
}
// Real empty-schema archive support. Nonempty product data must have its
// producer's historical reference/canonical/media closure validator first.
// Never count unverified rows as a successful backup or discard them.
export function assertProductArchive(snapshot,products=null,{historical=false}={}) {
 const admitted=productArchiveProfile(products);
 const ids=snapshot?.migrations?.map(m=>m.id);
 if(!Array.isArray(ids)||new Set(ids).size!==ids.length||!snapshot.tables||
    typeof snapshot.tables!=='object'||Array.isArray(snapshot.tables))fail('BACKUP_PRODUCT_INVENTORY',422);
 const known=manifest.productMigrations;
 const selected=known.filter(m=>ids.includes(m.id));
 const allowed=admitted.map(m=>m.id);
 const actualIds=ids.filter(id=>known.some(m=>m.id===id));
 if(JSON.stringify(actualIds)!==JSON.stringify(selected.map(m=>m.id))||
    actualIds.some(id=>!allowed.includes(id))||
    (!historical&&JSON.stringify(actualIds)!==JSON.stringify(allowed)))fail('BACKUP_PRODUCT_INVENTORY',422);
 const names=selected.flatMap(m=>m.tables);
 const actual=Object.keys(snapshot.tables).filter(n=>n.startsWith('product_rating_')||n.startsWith('product_diary_')).sort();
 if(JSON.stringify(actual)!==JSON.stringify([...names].sort())||
    selected.some(m=>snapshot.migrations.find(x=>x.id===m.id)?.sha256!==m.sha256)||
    names.some(n=>!Array.isArray(snapshot.tables[n])))fail('BACKUP_PRODUCT_INVENTORY',422);
 if(names.some(n=>snapshot.tables[n].length!==0))fail('BACKUP_PRODUCT_CLOSURE_NOT_QUALIFIED',503);
 return selected;
}
async function assertProductSchema(db,selected) {
 if(!selected.length)return;
 const {rows}=await db.query(schemaInventorySql);
 if(!compareSchema(rows,selected).compatible)fail('BACKUP_PRODUCT_SCHEMA_MISMATCH',422);
}
// R1 is an explicit isolated archive profile, never inferred from unknown tables.
// The normal v1 runtime has no dependency on preview migrations.
async function archiveProfile(r1,products=null) {
 const selected=productArchiveProfile(products);
 if(r1===null){
  if(selected.length)fail('BACKUP_PRODUCT_R1_REQUIRED',422);
  return {migrations,mandatory,empty:new Set(),r1:null,products:[]};
 }
 if(r1?.mode!=='CONTROLLED'||typeof r1.verifyArchive!=='function'||
    !Array.isArray(r1.ownerSubjects)||!r1.ownerSubjects.length||
    ![r1.scope,r1.epoch].every(v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v)))fail('BACKUP_R1_CONTROL_REQUIRED',422);
 const {default:contract}=await import('../research/iam/SCHEMA_CONTRACT.json',{with:{type:'json'}});
 const {captureR1RoleArchiveEvidence}=await import('../research/iam/special_role_sql.mjs');
 const {quarantineRestoredIam}=await import('../research/iam/restore_quarantine.mjs');
 const entries=Object.fromEntries(contract.migrations.map(m=>[m.id,['../research/iam/'+m.file,m.tables]]));
 if(JSON.stringify(Object.keys(entries).sort())!==JSON.stringify(iamIds))fail('BACKUP_R1_MIGRATION_HASHES_INVALID',422);
 const productEntries=Object.fromEntries(selected.map(m=>[m.id,[m.file,m.tables]]));
 return {migrations:{...migrations,...entries,...productEntries},mandatory:new Set([...mandatory,'005','006','007',...iamIds,...selected.map(m=>m.id)]),products:selected,
  empty:new Set(contract.retention.schemaOnlyEmpty),sensitive:[...contract.retention.critical,...contract.retention.encryptedQuarantined],
  r1, captureR1RoleArchiveEvidence, quarantineRestoredIam};
}
function r1Digest(snapshot,profile){
 const names=[...securityTables,...profile.sensitive];
 return digest({tables:Object.fromEntries(names.map(name=>[name,snapshot.tables[name]])),
  receipts:snapshot.tables.receipts.filter(raw=>{const key=JSON.parse(raw).key;return key.startsWith('iam-role-register:')||key.startsWith('iam-r1-upload:');})});
}

async function profiles(ids,profile,{captureOnly=false}={}) {
 // The serving closure contains fingerprints, not executable R1 migrations.
 // Restore always requires the original SQL files and checks their hashes.
 let staged=null;
 if(captureOnly&&profile.r1){
  try {
   staged=JSON.parse(await readFile(new URL('../research/iam/R1_ARCHIVE_MIGRATION_HASHES.json',import.meta.url),'utf8'));
  } catch(error) {
   if(error.code!=='ENOENT')throw error;
  }
  if(staged!==null&&(!staged||Array.isArray(staged)||typeof staged!=='object'||
   JSON.stringify(Object.keys(staged).sort())!==JSON.stringify(iamIds)||
   Object.values(staged).some(value=>typeof value!=='string'||!/^[a-f0-9]{64}$/.test(value))))fail('BACKUP_R1_MIGRATION_HASHES_INVALID',422);
 }
 return Promise.all(ids.map(async id => {
  if(staged&&Object.hasOwn(staged,id))return {id,sha256:staged[id]};
  const product=profile.products.find(m=>m.id===id);
  if(product&&captureOnly)return {id,sha256:product.sha256};
  const script=await readFile(new URL('../sql/'+profile.migrations[id][0],import.meta.url),'utf8');
  const sha256=sha(script);
  if(product&&sha256!==product.sha256)fail('BACKUP_PRODUCT_MIGRATION_HASH',422);
  return {id,sha256,script};
 }));
}

async function inventory(db) {
 return (await db.query(`SELECT c.relname AS name,c.relkind AS kind FROM pg_class c
 JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1
 AND c.relkind IN ('r','p','v','m','f','S') ORDER BY c.relname`,[schema])).rows;
}

async function layout(db) {
 const result=await db.query(`SELECT c.relname name,
  ARRAY(SELECT format('%s|%s|%s|%s|%s|%s',a.attname,format_type(a.atttypid,a.atttypmod),
    a.attnotnull,a.attidentity,a.attgenerated,pg_get_expr(d.adbin,d.adrelid))
   FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
   WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum) columns,
  ARRAY(SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid=c.oid ORDER BY conname) constraints,
  ARRAY(SELECT pg_get_indexdef(indexrelid) FROM pg_index WHERE indrelid=c.oid ORDER BY indexrelid::regclass::text) indexes,
  ARRAY(SELECT pg_get_triggerdef(oid) || '|' || tgenabled::text || '|' || pg_get_functiondef(tgfoid)
    FROM pg_trigger WHERE tgrelid=c.oid AND NOT tgisinternal ORDER BY tgname) triggers
 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname=$1 AND c.relkind='r' ORDER BY c.relname`,[schema]);
 return result.rows.filter(row=>!excluded.has(row.name));
}

function orderOf(ids,profile) {
 return ids.flatMap(id=>profile.migrations[id][1]);
}

async function captureRows(db,names,profile) {
 let count=0,bytes=0;
 const tables={};
 for (const name of names) {
  if(profile.empty.has(name)){tables[name]=[];continue;}
  // Keep the PostgreSQL representation, including exact bigint and numeric
  // literals. JavaScript never rounds a value while restoring these rows.
  const source=name==='package_media'
   ? `(SELECT uid,iid,operation_id,sha256,drive_file_id,NULL::text AS encrypted_session,verified,delivered_offset FROM ${schema}.${name})`
   : `${schema}.${name}`;
  const result=await db.query(`SELECT row_to_json(t)::text AS row FROM ${source} t
    ORDER BY row_to_json(t)::text COLLATE "C" LIMIT $1`,[maxRows-count+1]);
  count+=result.rows.length;
  bytes+=result.rows.reduce((sum,row)=>sum+Buffer.byteLength(row.row),0);
  if(count>maxRows || bytes>maxBytes) fail('BACKUP_SQL_LIMIT',422);
  tables[name]=result.rows.map(row=>row.row);
 }
 return tables;
}

// Same exact security digest as the existing encrypted R1 archive. Startup
// uses the caller's SERIALIZABLE READ ONLY transaction, never a restore,
// migration, separate writer or a pretend independent SQL proof.
export async function captureR1StartupEvidence(db,r1) {
 const profile=await archiveProfile(r1);
 const ro=(await db.query('SHOW transaction_read_only')).rows[0]?.transaction_read_only;
 if(ro!=='on')fail('IAM_MVP_STARTUP_READ_ONLY_REQUIRED');
 await db.query("SET LOCAL TIME ZONE 'UTC'");
 const names=[...new Set([...securityTables,...profile.sensitive,'receipts'])];
 const tables=await captureRows(db,names,profile);
 const roleArchive=await profile.captureR1RoleArchiveEvidence(db,r1);
 return {roleArchive,securityDigest:r1Digest({tables},profile)};
}
export async function capturePostgres(repository,authorize,{r1=null,products=null}={}) {
 const profile=await archiveProfile(r1,products);
 const db=await repository.pool.connect();
 try {
  // R1 authorization takes row locks. Never commit the capture transaction:
  // the callback is internal and must not persist mutations.
  await db.query(r1?'BEGIN ISOLATION LEVEL REPEATABLE READ':'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  await authorize(db);
  await db.query("SET LOCAL TIME ZONE 'UTC'");
  const objects=await inventory(db);
  const known=Object.values(profile.migrations).flatMap(value=>value[1]);
  if(objects.some(({name,kind})=>!(kind==='r' && (known.includes(name)||excluded.has(name))) &&
    !(kind==='S' && name==='outbox_id_seq'))) fail('BACKUP_SCHEMA_UNSUPPORTED',422);
  const present=new Set(objects.filter(({kind})=>kind==='r').map(({name})=>name));
  const ids=Object.keys(profile.migrations).filter(id=>profile.migrations[id][1].some(name=>present.has(name)));
  const names=orderOf(ids,profile);
  if([...profile.mandatory].some(id=>!ids.includes(id)) || names.some(name=>!present.has(name)) ||
      (ids.includes('006')&&!ids.includes('005')) || (ids.includes('007')&&!ids.includes('006'))) fail('BACKUP_SCHEMA_INCOMPLETE',422);
  await assertProductSchema(db,profile.products);
  const server=(await db.query('SHOW server_version_num')).rows[0].server_version_num;
  const sequence=(await db.query('SELECT last_value::text,is_called FROM p22_stage26.outbox_id_seq')).rows[0];
  const snapshot={format:r1?'p22-postgres-r1':'p22-postgres-v1',schema,serverMajor:Math.floor(Number(server)/10000),
   migrations:(await profiles(ids,profile,{captureOnly:true})).map(({id,sha256})=>({id,sha256})),layout:await layout(db),
   sequence,tables:await captureRows(db,names,profile)};
  assertProductArchive(snapshot,products);
  if(r1){
   snapshot.roleArchive=await profile.captureR1RoleArchiveEvidence(db,r1);
   snapshot.securityDigest=r1Digest(snapshot,profile);
  }
  await db.query(r1?'ROLLBACK':'COMMIT');
  return snapshot;
 } catch (error) {
  await db.query('ROLLBACK').catch(()=>{});
  throw error;
 } finally {
  db.release();
 }
}

export async function restorePostgres(snapshot,db,{r1=null,products=null}={}) {
 const selected=assertProductArchive(snapshot,products,{historical:true});
 const original={productRatings:selected.some(m=>m.id==='013'),productDiary:selected.some(m=>m.id==='014')};
 const profile=await archiveProfile(r1,original);
 const ids=snapshot?.migrations?.map(m=>m.id);
 if(snapshot?.format!==(r1?'p22-postgres-r1':'p22-postgres-v1') || snapshot.schema!==schema || !Array.isArray(ids) ||
    [...profile.mandatory].some(id=>!ids.includes(id)) ||
    JSON.stringify(ids)!==JSON.stringify(Object.keys(profile.migrations).filter(id=>ids.includes(id)))) {
  fail('RESTORE_SCHEMA_UNSUPPORTED',422);
 }
 const definitions=await profiles(ids,profile);
 if(!snapshot.tables||definitions.some((m,index)=>m.sha256!==snapshot.migrations[index].sha256) ||
    JSON.stringify(Object.keys(snapshot.tables).sort())!==JSON.stringify(orderOf(ids,profile).sort())) fail('RESTORE_SCHEMA_MISMATCH',422);
 if(r1){
  if([...profile.empty].some(n=>!Array.isArray(snapshot.tables[n])||snapshot.tables[n].length)||
   snapshot.roleArchive?.scope!==r1.scope||snapshot.roleArchive.epoch!==r1.epoch||
   snapshot.securityDigest!==r1Digest(snapshot,profile)||
   await r1.verifyArchive({snapshotDigest:digest(snapshot),roleArchive:snapshot.roleArchive,securityDigest:snapshot.securityDigest})!==true)fail('RESTORE_R1_ARCHIVE_UNVERIFIED',422);
 }
 await db.query(r1?'BEGIN ISOLATION LEVEL REPEATABLE READ':'BEGIN');
 try {
  // This guard is in addition to the worker using a newly created local DB.
  if((await db.query('SELECT 1 FROM pg_namespace WHERE nspname=$1',[schema])).rows.length) fail('RESTORE_TARGET_EXISTS',409);
  await db.query("SET LOCAL TIME ZONE 'UTC'");
  for(const definition of definitions) await db.exec(definition.script);
  await assertProductSchema(db,profile.products);
  if(digest(await layout(db))!==digest(snapshot.layout)) fail('RESTORE_LAYOUT_MISMATCH',422);
  if(r1)await db.query("DELETE FROM p22_stage26.iam_security_state WHERE scope='global' AND revision=0 AND recovery_status='QUARANTINED'");
  for(const name of orderOf(ids,profile)) {
   const identity=name==='outbox'?' OVERRIDING SYSTEM VALUE':'';
   // Use only known migration identifiers. Archive rows are bound parameters.
   const rows=snapshot.tables[name];
   for(let index=0;index<rows.length;index+=200) {
    await db.query(`INSERT INTO ${schema}.${name}${identity}
      SELECT entry.* FROM jsonb_populate_recordset(NULL::${schema}.${name},$1::jsonb) entry`,
     ['['+rows.slice(index,index+200).join(',')+']']);
   }
  }
  const readBack=await captureRows(db,orderOf(ids,profile),profile);
  for (const name of orderOf(ids,profile)) {
   // PostgreSQL may normalize nested JSON types on INSERT. Compare exact
   // row JSON for the known schema while still preserving large integers.
   if(JSON.stringify(readBack[name])!==JSON.stringify(snapshot.tables[name])) fail('RESTORE_ROWS_MISMATCH',422);
  }
  let iamEvidence=null;
  if(r1){
   const roleArchive=await profile.captureR1RoleArchiveEvidence(db,r1);
   if(digest(roleArchive)!==digest(snapshot.roleArchive)||r1Digest({...snapshot,tables:readBack},profile)!==snapshot.securityDigest)fail('RESTORE_R1_EVIDENCE_MISMATCH',422);
   iamEvidence=await profile.quarantineRestoredIam(db,{operations:true});
  }
  // Security data is verified above. Restored grants never become effective.
  await db.exec(`UPDATE ${schema}.authority SET role='CLIENT', role_version=role_version+1, can_manage_subordinate_roles=false;
   UPDATE ${schema}.sessions SET revoked=true;
   INSERT INTO ${schema}.installation_security(iid,blocked,generation)
    SELECT iid,true,1 FROM ${schema}.installations
    ON CONFLICT (iid) DO UPDATE SET blocked=true,generation=installation_security.generation+1;
   UPDATE ${schema}.outbox SET state='DELIVERED',payload=NULL;`);
  if(!/^[1-9][0-9]{0,18}$/.test(snapshot.sequence?.last_value??'') || typeof snapshot.sequence.is_called!=='boolean') {
   fail('RESTORE_SEQUENCE_MISMATCH',422);
  }
  await db.query(`SELECT setval(pg_get_serial_sequence('${schema}.outbox','id'),
   GREATEST($1::bigint,COALESCE(MAX(id),0)),$2::boolean OR MAX(id) IS NOT NULL) FROM ${schema}.outbox`,
   [snapshot.sequence.last_value,snapshot.sequence.is_called]);
  if(ids.includes('005')) await db.exec(`UPDATE ${schema}.package_admissions SET cancelled=true`);
  if(ids.includes('007')) await db.exec(`UPDATE ${schema}.v2_plans SET cancelled=true;
   UPDATE ${schema}.v2_blobs SET lease=NULL;
   UPDATE ${schema}.capsule_proof_jobs SET state='rejected',error='CAPSULE_RESTORE_REAUTHORIZE',
    lease_id=NULL,lease_until=0 WHERE state IN ('pending','retry','running');`);
  if(ids.includes('002')) await db.exec(`UPDATE ${schema}.billing_cache SET lease_id=NULL,lease_until=0`);
  if(ids.includes('008')) await db.exec(`UPDATE ${schema}.admin_account_rollups SET dirty=true;
   UPDATE ${schema}.admin_drive_observations SET lease_id=NULL,lease_until_ms=0`);
  const counts=(await db.query(`SELECT
   (SELECT count(*)::int FROM ${schema}.authority WHERE role<>'CLIENT' OR can_manage_subordinate_roles) AS "activePrivileges",
   (SELECT count(*)::int FROM ${schema}.sessions WHERE NOT revoked) AS "activeSessions",
   (SELECT count(*)::int FROM ${schema}.installations i LEFT JOIN ${schema}.installation_security s ON s.iid=i.iid
    WHERE s.blocked IS DISTINCT FROM true) AS "unblockedInstallations"`)).rows[0];
  if(Object.values(counts).some(n=>n!==0)) fail('RESTORE_AUTHORITY_NOT_QUARANTINED');
  await db.query('COMMIT');
  return {schema:snapshot.schema,rows:Object.fromEntries(Object.entries(snapshot.tables).map(([k,v])=>[k,v.length])),
   databaseVerified:true,...counts,...(iamEvidence?{iamEvidence,roleArchive:snapshot.roleArchive,archivedSecurityDigest:snapshot.securityDigest}: {})};
 } catch(error) {
  await db.query('ROLLBACK').catch(()=>{});
  throw error;
 }
}
