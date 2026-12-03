import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {createServer} from 'node:http';
import {once} from 'node:events';
import test from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {handler,start} from '../compute.mjs';
import {PostgresRepository} from '../adapters/postgres.mjs';
import {e0Database,e0Operations,e0PreflightPath} from '../core/e0_profile.mjs';
import {readMigration,schemaProfile} from '../core/schema_profile.mjs';

const target='01a2123c-1952-7e3c-bfba-dc19aecd993a/01a21334-6ca1-7504-b994-a3b2a35445d4/01a21334-6ca0-760d-ad58-0ae8114257f7/01a21334-6ca1-752c-ad19-2ace271bde70/a35bf1db-9a2a-4e9a-8a7d-9a298478cf51/db-73668cde0052/br-05969923a336/ep-4f6418f5a208/01a21410-eb7b-7a88-a980-d6c8894512be';
const baseline={driveVault:true,packageAdmission:true};
const all=schemaProfile({...baseline,capsulesV2:true,adminV1:true,billing:true});
const statements=await Promise.all(all.map(readMigration));
const sha=value=>createHash('sha256').update(value).digest('hex');
const migration='/_staging/ops/migrate';

function database(t,{name=e0Database}={}) {
 const pg=new PGlite(),queries=[];
 let inject=()=>{};
 const query=async(sql,args)=>{
  queries.push(sql);
  const result=args===undefined?(await pg.exec(sql)).at(-1):await pg.query(sql,args);
  // PGlite uses its embedded postgres DB. The actual name is also tested against native PG17.
  if(sql==='SELECT current_database() AS database' && name) {
   assert.equal(result.rows[0].database,'postgres');
   result.rows[0].database=name;
  }
  inject(sql);
  return result;
 };
 const pool={query,connect:async()=>({query,release(){}})};
 t.after(()=>pg.close());
 return {pool,repository:new PostgresRepository(pool),queries,inject:hook=>{inject=hook;}};
}

test('operator routes require fixed target, maintenance, separate expiry and capability, no request body',async t=>{
 const a=randomBytes(32).toString('base64url'),b=randomBytes(32).toString('base64url');
 const env={P22_ENVIRONMENT:'staging',P22_E0_PROFILE:'E0_PREFLIGHT',P22_SERVICE_MODE:'MAINTENANCE',
  P22_STAGING_SYNTHETIC:'enabled',P22_STAGING_GOOGLE:'disabled',P22_MIGRATION_MODE:'off',P22_E0_TARGET_BINDING:target,
  P22_E0_PREFLIGHT_SHA256:sha(a),P22_E0_PREFLIGHT_UNTIL:'173800',
  P22_E0_UPGRADE_SHA256:sha(b),P22_E0_UPGRADE_UNTIL:'173800',P22_E0_APPROVED_COUNTS_SHA256:sha('reviewed')};
 let now=1000,reads=0,writes=0;
 const repository={
  async inspectE0(){reads++;return {baselineReady:true};},
  async migrateE0(expected,options){writes++;assert.equal(expected,sha('reviewed'));return {includeMissingAdmission:options.includeMissingAdmission};},
 };
 const operator=e0Operations({env,repository,clock:()=>now});
 const server=createServer(handler({env:{P22_SERVICE_MODE:'MAINTENANCE'},repository,enabled:true,
  inspectE0:operator.inspect,applyMigration:operator.migrate})).listen(0,'127.0.0.1');
 t.after(()=>server.close());await once(server,'listening');
 const request=(path,cap,options={})=>fetch('http://127.0.0.1:'+server.address().port+path,
  {method:'POST',headers:{Authorization:'Bearer '+cap},...options});
 const denies=[
  [e0PreflightPath+'?sql=select',a,{},404],
  [e0PreflightPath,a,{method:'GET'},405],
  [e0PreflightPath,a,{body:'{}'},422],
  [e0PreflightPath,b,{},401],
  [migration,b,{},403],
  ['/_staging/session/restore',a,{body:'not-json'},503],
  ['/_staging/ops/drive-probe',a,{},404],
  ['/_staging/ops/drive-rotation-pin',a,{method:'GET'},404],
  ['/_staging/drive-oauth/start',a,{},404],
  ['/_staging/admin/backup/create',a,{},404],
 ];
 for(const [path,cap,options,status] of denies) assert.equal((await request(path,cap,options)).status,status);
 for(const [key,value] of [
  ['P22_SERVICE_MODE','NORMAL'],['P22_STAGING_SYNTHETIC','disabled'],['P22_E0_TARGET_BINDING','wrong'],
  ['P22_STAGING_GOOGLE','enabled'],['P22_MIGRATION_MODE','window'],
  ['P22_E0_PREFLIGHT_UNTIL','173801'],['P22_E0_PREFLIGHT_UNTIL','0'],['P22_NATIVE_PROBE_MODE','diagnostic-window'],
  ['P22_BACKUP','enabled'],['P22_DRIVE_BOOTSTRAP','enabled'],
 ]) {
  const prior=env[key];env[key]=value;
  assert.equal((await request(e0PreflightPath,a)).status,403);
  if(prior===undefined)delete env[key];else env[key]=prior;
 }
 assert.deepEqual([reads,writes],[0,0]);
 const inspection=await request(e0PreflightPath,a);
 assert.equal(inspection.status,200);
 assert.equal(inspection.headers.get('cache-control'),'no-store');
 assert.deepEqual(await inspection.json(),{baselineReady:true});
 now=4600; // Activation consumed one hour of the original 48-hour window.
 env.P22_E0_PROFILE='UPGRADE_006_008';
 assert.equal((await request(migration,a)).status,401);
 assert.deepEqual(await (await request(migration,b)).json(),{includeMissingAdmission:false});
 env.P22_E0_PROFILE='UPGRADE_005_008';
 assert.equal((await request(migration,a)).status,401);
 assert.deepEqual(await (await request(migration,b)).json(),{includeMissingAdmission:true});
 now=173800;
 assert.equal((await request(e0PreflightPath,a)).status,403);
 assert.equal((await request(migration,b)).status,403);
 assert.deepEqual([reads,writes],[1,2]);
 assert.equal((await request('/healthz',a,{method:'GET'})).status,200);
 await assert.rejects(start({...env,P22_STAGE26_DATABASE_URL:'postgresql://localhost/wrong'}),{code:'SCHEMA_TARGET_MISMATCH'});
});

test('read-only evidence is allowlisted, upgrade sends only pinned 006–008 and repeat is a no-op',async t=>{
 const {repository,pool,queries}=database(t);
 await repository.migrate(baseline);
 await pool.query("INSERT INTO p22_stage26.identities VALUES($1,$2,$3)",
  ['internal-identity','https://accounts.google.com','private-test-subject']);
 await pool.query("INSERT INTO p22_stage26.authority(uid) VALUES($1)",['internal-identity']);
 await pool.query("INSERT INTO p22_stage26.receipts VALUES($1,$2,'{}')",['private-receipt','private-fingerprint']);
 queries.length=0;
 const before=await repository.inspectE0();
 assert.equal(queries[0],'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
 assert.ok(queries.slice(1,-1).every(sql=>/^\s*(SET LOCAL|SELECT)\b/.test(sql)));
 assert.ok(queries.every(sql=>!sql.includes('FROM p22_stage26.drive_oauth_vault')));
 assert.equal(before.baselineReady,true);
 assert.equal(before.suffixState,'missing');
 assert.equal(before.schema.find(({id})=>id==='002').status,'missing');
 assert.deepEqual(before.data.issuers,{synthetic:'0',google:'1',other:'0'});
 assert.equal(before.data.datasets.find(({name})=>name==='receipts').count,'1');
 assert.doesNotMatch(JSON.stringify(before),/private-test-subject|internal-identity|private-receipt|private-fingerprint/);
 await assert.rejects(repository.migrateE0(sha('wrong evidence')),{code:'E0_DATA_REVIEW_REQUIRED'});
 queries.length=0;
 const applied=await repository.migrateE0(before.data.approvalDigest);
 assert.deepEqual(queries.filter(sql=>statements.includes(sql)),statements.slice(5));
 assert.equal(queries[0],'BEGIN ISOLATION LEVEL SERIALIZABLE');
 assert.ok(queries.includes('SELECT pg_advisory_xact_lock(2726001)'));
 assert.deepEqual(applied.applied,['006','007','008']);
 assert.ok(applied.observed.every(x=>x.status==='compatible'));
 assert.equal((await repository.inspectE0()).suffixState,'compatible');
 queries.length=0;
 assert.deepEqual((await repository.migrateE0(before.data.approvalDigest)).applied,[]);
 assert.ok(queries.every(sql=>!statements.includes(sql)));
});

test('wrong database, missing baseline, schema drift and runtime failure leave live-style DDL untouched',async t=>{
 const wrong=database(t,{name:null});
 await assert.rejects(wrong.repository.inspectE0(),{code:'SCHEMA_TARGET_MISMATCH'});
 await assert.rejects(wrong.repository.migrateE0(sha('x')),{code:'SCHEMA_TARGET_MISMATCH'});
 assert.ok(!wrong.queries.some(sql=>statements.includes(sql)));

 const {repository,pool,queries,inject}=database(t);
 await repository.migrate();
 let data=await repository.inspectE0();
 await assert.rejects(repository.migrateE0(data.data.approvalDigest),{code:'E0_BASELINE_INCOMPATIBLE'});
 await repository.migrate(baseline);
 await pool.query('CREATE TABLE p22_stage26.package_media (wrong integer)');
 data=await repository.inspectE0();
 assert.equal(data.suffixState,'incompatible_or_partial');
 await assert.rejects(repository.migrateE0(data.data.approvalDigest),{code:'E0_SCHEMA_INCOMPATIBLE'});
 await pool.query('DROP TABLE p22_stage26.package_media');
 await pool.query('CREATE TABLE public.unknown_dataset (val integer)');
 data=await repository.inspectE0();
 assert.ok(data.unexpectedObjects>0);
 await assert.rejects(repository.migrateE0(data.data.approvalDigest),{code:'E0_SCHEMA_INCOMPATIBLE'});
 await pool.query('DROP TABLE public.unknown_dataset');

 inject(sql=>{if(sql===statements[6])throw Error('controlled 007 failure');});
 queries.length=0;
 data=await repository.inspectE0();
 await assert.rejects(repository.migrateE0(data.data.approvalDigest),/controlled 007 failure/);
 assert.equal(queries.at(-1),'ROLLBACK');
 assert.equal((await repository.inspectE0()).suffixState,'missing');
});

test('R2 applies only 005–008 over an intact older synthetic baseline and rolls back 005 on failure',async t=>{
 const {repository,pool,queries,inject}=database(t);
 await repository.migrate({driveVault:true});
 const options={includeMissingAdmission:true};
 const before=await repository.inspectE0();
 assert.equal(before.baselineReady,false);
 assert.equal(before.schema.find(({id})=>id==='005').status,'missing');
 await pool.query("INSERT INTO p22_stage26.identities VALUES ('test-uid','https://accounts.google.com','fixture')");
 const nonSynthetic=await repository.inspectE0();
 await assert.rejects(repository.migrateE0(nonSynthetic.data.approvalDigest,options),{code:'E0_DATA_REVIEW_REQUIRED'});
 await pool.query("DELETE FROM p22_stage26.identities WHERE uid='test-uid'");
 inject(sql=>{if(sql===statements[6])throw Error('controlled R2 failure');});
 queries.length=0;
 await assert.rejects(repository.migrateE0(before.data.approvalDigest,options),/controlled R2 failure/);
 assert.equal(queries.at(-1),'ROLLBACK');
 assert.equal((await repository.inspectE0()).schema.find(({id})=>id==='005').status,'missing');
 inject(()=>{});
 queries.length=0;
 const result=await repository.migrateE0(before.data.approvalDigest,options);
 assert.deepEqual(result.applied,['005','006','007','008']);
 assert.deepEqual(queries.filter(sql=>statements.includes(sql)),statements.slice(4));
 const after=await repository.inspectE0();
 assert.equal(after.baselineReady,true);
 assert.equal(after.suffixState,'compatible');
 assert.equal(after.schema.find(({id})=>id==='002').status,'missing');
 assert.deepEqual((await repository.migrateE0(after.data.approvalDigest,options)).applied,[]);
});
