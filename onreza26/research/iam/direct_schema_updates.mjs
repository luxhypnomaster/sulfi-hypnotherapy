// DIRECT schema lifecycle after a verified V1 installation and authority admission.
// Application-internal, fixed source SQL only; no HTTP/operator-supplied SQL.
// Caller holds the existing transaction and pg_advisory_xact_lock(2726001).
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {digest} from '../../core/contracts.mjs';
import {schemaInventorySql,schemaEvidenceKey,schemaProfile} from '../../core/schema_profile.mjs';
import {greenfieldBaseProfile} from './greenfield_target.mjs';
const table='schema_migrations';
const sha=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const err=code=>{throw Error(code);};
const iam=Object.freeze(["iam_access_bindings","iam_content_denials","iam_download_bindings","iam_enrollment_challenges","iam_installation_identity","iam_legacy_installation_claims","iam_policy_versions","iam_rate_windows","iam_resume_challenges","iam_security_events","iam_security_state","iam_session_families","iam_stepup_challenges","iam_trust_links","iam_user_security"]);
const baseTables=Object.freeze(["admin_account_rollups","admin_accounts","admin_contact_ack","admin_contact_events","admin_drive_observations","admin_incident_ack","admin_incidents","admin_install_releases","admin_program_installs","admin_program_releases","admin_programs","admin_rate","admin_rating_epochs","admin_rating_events","admin_rating_votes","admin_tracking","admin_transfer_facts","authority","capsule_proof_jobs","catalog_media_revisions","drive_oauth_vault","heads","identities","installation_security","installations","outbox","package_admissions","package_media","published_media","receipts","sessions","snapshots","v2_blob_refs","v2_blobs","v2_meta","v2_plans"]);
const historyKeys=Object.freeze([
 'table|schema_migrations|',
 'column|schema_migrations.version|integer NOT NULL',
 'column|schema_migrations.file|text NOT NULL',
 'column|schema_migrations.sha256|text NOT NULL',
 'column|schema_migrations.baseline_fingerprint|text NOT NULL',
 'column|schema_migrations.previous_fingerprint|text NOT NULL',
 'column|schema_migrations.fingerprint|text NOT NULL',
 'constraint|schema_migrations.schema_migrations_pkey|PRIMARY KEY (version)',
 'index|schema_migrations_pkey|CREATE UNIQUE INDEX schema_migrations_pkey ON schema_migrations USING btree (version)'
]);
const migrations=Object.freeze([
 Object.freeze({version:2,file:'015_direct_schema_history.sql',sha256:'8f159ad473da301ced21f26525a8dc62d832b8a83f3d7960b78561f3622da8d2',requires:historyKeys})
]);
export const directSchemaVersion=2;
const legacyOnly=new Set(['column|installations.uid|text NOT NULL','constraint|installations.installations_uid_fkey|FOREIGN KEY (uid) REFERENCES identities(uid)']);
function migrationRecord(m,baseline,previous){
 const body={version:m.version,file:m.file,sha256:m.sha256,baseline_fingerprint:baseline,previous_fingerprint:previous};
 return {...body,fingerprint:digest(body)};
}
// Validate the complete known prefix; an unexpected or torn history is not repaired.
export function planDirectSchemaUpdates(rows,baseline){
 if(!Array.isArray(rows)||!sha(baseline)||rows.length>migrations.length)err('DIRECT_SCHEMA_HISTORY_CONFLICT');
 let previous=baseline;
 for(let i=0;i<rows.length;i++){
  const m=migrations[i],expected=migrationRecord(m,baseline,previous);
  const row=rows[i];
  if(!row||Object.keys(row).length!==Object.keys(expected).length||
     Object.entries(expected).some(([k,v])=>row[k]!==v))err('DIRECT_SCHEMA_HISTORY_CONFLICT');
  previous=expected.fingerprint;
 }
 return {version:rows.length+1,previous,pending:migrations.slice(rows.length)};
}
function assertBase(rows){
 const keys=new Set(rows.map(schemaEvidenceKey)),tables=rows.filter(r=>r.kind==='table').map(r=>r.name).sort();
 const billing=tables.includes('billing_cache');
 const allowed=[...baseTables,...iam,...(billing?['billing_cache']:[]),...(tables.includes(table)?[table]:[])].sort();
 if(JSON.stringify(tables)!==JSON.stringify(allowed))err('DIRECT_SCHEMA_BASELINE_UNKNOWN');
 const required=greenfieldBaseProfile().flatMap(m=>m.requires).filter(k=>!legacyOnly.has(k));
 if(billing)required.push(...schemaProfile({billing:true}).find(m=>m.id==='002').requires);
 if(required.some(k=>!keys.has(k))||[...legacyOnly].some(k=>keys.has(k)))err('DIRECT_SCHEMA_BASELINE_UNKNOWN');
 return {keys,history:tables.includes(table)};
}
function assertHistoryShape(keys){
 const own=[...keys].filter(k=>{const [kind,name]=k.split('|');return kind==='table'&&name===table||
  ['column','constraint'].includes(kind)&&name.startsWith(table+'.')||kind==='index'&&name.startsWith(table+'_');});
 if(own.length!==historyKeys.length||historyKeys.some(k=>!keys.has(k)))err('DIRECT_SCHEMA_HISTORY_SHAPE');
}
async function readSql(m){
 const bytes=await readFile(new URL('../../sql/'+m.file,import.meta.url));
 if(createHash('sha256').update(bytes).digest('hex')!==m.sha256)err('SCHEMA_MANIFEST_MISMATCH');
 return bytes.toString('utf8');
}
export async function advanceDirectSchema(c,initialReceipt){
 const baseline=digest(initialReceipt);
 let observed=assertBase((await c.query(schemaInventorySql)).rows);
 let rows=[];
 if(observed.history){
  assertHistoryShape(observed.keys);
  rows=(await c.query('SELECT version,file,sha256,baseline_fingerprint,previous_fingerprint,fingerprint FROM p22_stage26.schema_migrations ORDER BY version')).rows;
  if(!rows.length)err('DIRECT_SCHEMA_HISTORY_CONFLICT');
 }
 const plan=planDirectSchemaUpdates(rows,baseline);
 // An explicit immutable SQL migration and postconditions for each version.
 // Existing V1 data/receipts/floor are never rewritten by this migration.
 let previous=plan.previous;
 for(const m of plan.pending){
  await c.query(await readSql(m));
  observed=assertBase((await c.query(schemaInventorySql)).rows);
  assertHistoryShape(observed.keys);
  if(m.requires.some(k=>!observed.keys.has(k)))err('DIRECT_SCHEMA_POSTCONDITION');
  const row=migrationRecord(m,baseline,previous);
  const q=await c.query('INSERT INTO p22_stage26.schema_migrations(version,file,sha256,baseline_fingerprint,previous_fingerprint,fingerprint) VALUES($1,$2,$3,$4,$5,$6) RETURNING fingerprint',
   [row.version,row.file,row.sha256,row.baseline_fingerprint,row.previous_fingerprint,row.fingerprint]);
  if(q.rows.length!==1||q.rows[0].fingerprint!==row.fingerprint)err('DIRECT_SCHEMA_HISTORY_UNKNOWN');
  previous=row.fingerprint;
 }
 const finalRows=(await c.query('SELECT version,file,sha256,baseline_fingerprint,previous_fingerprint,fingerprint FROM p22_stage26.schema_migrations ORDER BY version')).rows;
 const final=planDirectSchemaUpdates(finalRows,baseline);
 if(final.version!==directSchemaVersion||final.pending.length)err('DIRECT_SCHEMA_POSTCONDITION');
 return final.version;
}
