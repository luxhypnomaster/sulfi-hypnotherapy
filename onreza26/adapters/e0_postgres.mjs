import {createHash} from 'node:crypto';
import {compareSchema,probeSchema,readMigration,schemaInventorySql,schemaProfile,verifySchemaTarget} from '../core/schema_profile.mjs';
import {e0Database} from '../core/e0_profile.mjs';
import {fail} from '../core/security.mjs';

const required=schemaProfile({driveVault:true,capsulesV2:true,adminV1:true});
const all=schemaProfile({driveVault:true,capsulesV2:true,adminV1:true,billing:true});
const baseline=new Set(['001','003','004','005']);
const admission=required.find(({id})=>id==='005');
const suffix=required.filter(({id})=>['006','007','008'].includes(id));
const objectName=key=>key.split('|',2).join('|');
const expected=new Set(all.flatMap(({requires})=>requires.map(objectName)));
const tables=all.flatMap(({requires})=>requires.filter(key=>key.startsWith('table|')).map(key=>key.split('|')[1]));
const metadataTables=new Set(['drive_oauth_vault','admin_tracking']);

async function inventory(client) {
 const {rows}=await client.query(schemaInventorySql);
 const actual=new Set(rows.map(row=>row.kind+'|'+row.name));
 const {migrations}=compareSchema(rows,all);
 const schema=migrations.map(({id,missing},index)=>{
  const present=all[index].requires.some(key=>actual.has(objectName(key)));
  return {id,status:missing.length ? present ? 'incompatible_or_partial' : 'missing' : 'compatible',
   missing:missing.map(objectName)};
 });
 const {rows:[extra]}=await client.query(`
  SELECT count(*)::text AS count FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
  WHERE c.relkind IN ('r','p','f','v','m')
   AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_%'
   AND NOT (n.nspname='p22_stage26' AND c.relkind='r' AND c.relname::text=ANY($1::text[]))`,[tables]);
 const unexpectedObjects=Number(extra.count)+rows.filter(row=>row.kind!=='table' && !expected.has(row.kind+'|'+row.name)).length;
 const baselineReady=schema.filter(({id})=>baseline.has(id)).every(({status})=>status==='compatible');
 const addenda=schema.filter(({id})=>suffix.some(migration=>migration.id===id)).map(({status})=>status);
 const suffixState=addenda.every(status=>status==='compatible') ? 'compatible' :
  addenda.every(status=>status==='missing') ? 'missing' : 'incompatible_or_partial';
 return {schema,unexpectedObjects,baselineReady,suffixState,actual};
}

async function counts(client,actual,schema) {
 // Query only fixed known relations. Vault contents and tracking metadata are excluded.
 const present=tables.filter(name=>actual.has('table|'+name) && !metadataTables.has(name));
 const datasets=present.length ? (await client.query(present.map(name=>
  `SELECT '${name}' AS name,count(*)::text AS count FROM p22_stage26.${name}`).join(' UNION ALL '))).rows : [];
 const compatibleIds=schema.find(({id})=>id==='001').status==='compatible';
 const issuers=compatibleIds ? (await client.query(`SELECT
  count(*) FILTER (WHERE issuer='urn:alchemist:synthetic-idp')::text AS synthetic,
  count(*) FILTER (WHERE issuer='https://accounts.google.com')::text AS google,
  count(*) FILTER (WHERE issuer NOT IN ('urn:alchemist:synthetic-idp','https://accounts.google.com'))::text AS other
  FROM p22_stage26.identities`)).rows[0] : null;
 const authority=compatibleIds ? (await client.query(`SELECT
  count(*) FILTER (WHERE role IN ('OWNER','ADMIN'))::text AS privileged,
  count(*) FILTER (WHERE role NOT IN ('OWNER','ADMIN'))::text AS other
  FROM p22_stage26.authority`)).rows[0] : null;
 const stable=datasets.filter(row=>row.count!=='0').sort((a,b)=>a.name.localeCompare(b.name));
 const approvalDigest=createHash('sha256').update(JSON.stringify({datasets:stable,issuers,authority})).digest('hex');
 return {datasets,issuers,authority,approvalDigest};
}

async function evidence(client) {
 const {actual,...observed}=await inventory(client);
 const data=await counts(client,actual,observed.schema);
 return {database:e0Database,schema:observed.schema,baselineReady:observed.baselineReady,
  unexpectedObjects:observed.unexpectedObjects,suffixState:observed.suffixState,data};
}

async function limit(client) {
 await client.query("SET LOCAL statement_timeout = '8s'");
 await client.query("SET LOCAL lock_timeout = '2s'");
 await client.query('SET LOCAL row_security = off');
}

export async function inspectE0(pool) {
 const client=await pool.connect();
 try {
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  await limit(client);
  await verifySchemaTarget(client,e0Database);
  const observed=await evidence(client);
  await client.query('COMMIT');
  return observed;
 } catch(error) {
  try {await client.query('ROLLBACK');} catch {}
  throw error;
 } finally {
  client.release();
 }
}

export async function migrateE0(repository,approvedCounts,{includeMissingAdmission=false}={}) {
 const candidates=includeMissingAdmission ? [admission,...suffix] : suffix;
 const pinnedSql=await Promise.all(candidates.map(readMigration));
 return repository.transaction(async client=>{
  await limit(client);
  await verifySchemaTarget(client,e0Database);
  await client.query('SELECT pg_advisory_xact_lock(2726001)');
  const before=await evidence(client);
  const admissionMissing=before.schema.find(({id})=>id==='005').status==='missing';
  const needAdmission=includeMissingAdmission && admissionMissing && before.suffixState==='missing';
  const essentialReady=before.schema.filter(({id})=>baseline.has(id)&&id!=='005')
   .every(({status})=>status==='compatible');
  if (!before.baselineReady && !(needAdmission && essentialReady)) fail('E0_BASELINE_INCOMPATIBLE',409);
  if (before.unexpectedObjects || before.suffixState==='incompatible_or_partial') fail('E0_SCHEMA_INCOMPATIBLE',409);
  if (before.data.approvalDigest!==approvedCounts) fail('E0_DATA_REVIEW_REQUIRED',409);
  if (includeMissingAdmission && (before.data.issuers?.google!=='0' || before.data.issuers?.other!=='0')) {
   fail('E0_DATA_REVIEW_REQUIRED',409);
  }
  if (before.suffixState==='compatible') {
   return {status:'SCHEMA_ALREADY_COMPATIBLE',applied:[],observed:before.schema};
  }
  const skip=includeMissingAdmission && !needAdmission ? 1 : 0;
  for(const statement of pinnedSql.slice(skip))await client.query(statement);
  await client.query(`INSERT INTO p22_stage26.admin_tracking VALUES('client:public',$1)
   ON CONFLICT DO NOTHING`,[repository.clock()*1000]);
  const observed=await probeSchema(client,required);
  if (!observed.compatible) fail('E0_SCHEMA_READBACK_FAILED');
  return {status:'SCHEMA_MIGRATED',applied:candidates.slice(skip).map(({id})=>id),
   observed:observed.migrations.map(({id})=>({id,status:'compatible'}))};
 },{applyFailureInjection:false});
}
