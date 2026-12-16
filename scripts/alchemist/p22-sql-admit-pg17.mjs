// Disposable local PostgreSQL integration only. Never read a provider URI or credential.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {writeFileSync,mkdirSync} from 'node:fs';
import {inspectDirectAdmission} from './p22-sql-admit-audit.mjs';
const port=Number(process.env.P22_AUDIT_FIXTURE_PORT),temp=process.env.RUNNER_TEMP;
assert(Number.isInteger(port)&&port>0&&port<=65535&&temp);
const sourceRoot=join(process.cwd(),'p22source');
const {Pool}=createRequire(join(temp,'p22-sql-tool','package.json'))('pg');
const {PostgresRepository}=await import(pathToFileURL(join(sourceRoot,'onreza26/adapters/postgres.mjs')).href);
const profile={driveVault:true,packageAdmission:true,packageMedia:true,capsulesV2:true,adminV1:true};
const pools=[];
function db(database){assert(['p22_fixture_legacy','p22_fixture_clean'].includes(database));const pool=new Pool({host:'127.0.0.1',port,user:'postgres',password:'p22_fixture_only',database,ssl:false,max:1});pools.push(pool);return {pool,repo:new PostgresRepository(pool,{expectedDatabase:database}),expected:{database,scope:'fixture_scope',epoch:'fixture_epoch',targetRef:'fixture_target'}};}
async function snapshot(d){return d.repo.transaction(c=>inspectDirectAdmission(c,{sourceRoot,expected:d.expected,expectedRole:'postgres'}),{readOnly:true,applyFailureInjection:false});}
let phase='BOOTSTRAP';
try{
 const legacy=db('p22_fixture_legacy'),clean=db('p22_fixture_clean');
 const version=(await legacy.pool.query("SELECT current_setting('server_version_num') AS n")).rows[0].n;
 assert.equal(Math.floor(Number(version)/10000),17);
 phase='LEGACY_MIGRATE';await legacy.repo.migrate(profile);
 await legacy.pool.query("INSERT INTO p22_stage26.drive_oauth_vault(client_id,folder_id,owner_permission_id,encrypted_refresh_token) VALUES('fixture','fixture','fixture','FIXTURE_PRIVATE_TOKEN')");
 await legacy.pool.query('CREATE TABLE public.p22_fixture_dependency (uid text REFERENCES p22_stage26.identities(uid))');
 phase='LEGACY_AUDIT';const a=await snapshot(legacy);
 assert.equal(a.state,'COMPLETE',JSON.stringify(a.errors));assert.equal(a.iam.missing.length,15);assert.equal(a.iam.legacyUid,true);
 assert.equal(a.protected.vaultRows,'1');assert.equal(a.admit.schemaReceipt.status,'ABSENT');assert.equal(a.admit.inventory,'FAIL');
 assert(a.foreignKeys.some(x=>x.fromSchema==='public'&&x.toSchema==='p22_stage26'));
 assert(!JSON.stringify(a).includes('FIXTURE_PRIVATE_TOKEN'));
 phase='GREENFIELD_MIGRATE';await clean.repo.migrate({greenfield:{...clean.expected,operationId:'fixture-operation',startupOperationId:'fixture-startup',installationAuthorizationRef:'direct-p22',authorityDigest:'a'.repeat(64)}});
 phase='GREENFIELD_AUDIT';const b=await snapshot(clean);
 assert.equal(b.state,'COMPLETE',JSON.stringify(b.errors));assert.equal(b.iam.inventoryMatch,true);assert.equal(b.admit.requiredTriggers,'PASS');
 assert.equal(b.admit.schemaReceipt.status,'PASS');assert.equal(b.admit.virginTarget,'PASS');assert.equal(b.admit.quarantinedLocalCompatible,true);assert.equal(b.admit.directFloor.status,'ABSENT');
 const schema=Object.fromEntries(['relations','columns','constraints','indexes','triggers'].map(k=>[k,b[k]]));
 const dir=join(temp,'direct-p22');mkdirSync(dir,{recursive:true});
 writeFileSync(join(dir,'PG17_REFERENCE.json'),JSON.stringify({state:'PG17_PASS',serverVersionNum:version,legacyCase:'PASS',cleanCase:'PASS',schema}),{mode:0o600});
 console.log('PG17_REAL_LEGACY_AND_GREENFIELD_PASS');
}catch(e){
 const c=typeof e?.code==='string'&&/^(ERR_ASSERTION|[0-9A-Z]{5})$/.test(e.code)?e.code:typeof e?.message==='string'&&/^(IAM_|SQL_|SCHEMA_)[A-Z0-9_]+$/.test(e.message)?e.message:'UNKNOWN';
 const dir=join(temp,'direct-p22');mkdirSync(dir,{recursive:true});writeFileSync(join(dir,'PG17_REFERENCE.json'),JSON.stringify({state:'PG17_FAIL',phase,code:c}),{mode:0o600});
 console.error('PG17_FAIL',phase,c);process.exitCode=1;
}finally{await Promise.all(pools.map(p=>p.end()));}
