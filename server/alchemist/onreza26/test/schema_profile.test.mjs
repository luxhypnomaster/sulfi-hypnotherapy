import assert from 'node:assert/strict';
import test from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {PostgresRepository} from '../adapters/postgres.mjs';
import {probeSchema,readMigration,schemaProfile} from '../core/schema_profile.mjs';

const full={driveVault:true,capsulesV2:true,adminV1:true};
function database(t) {
 const db=new PGlite();
 t.after(()=>db.close());
 const query=(sql,args)=>args===undefined ? db.exec(sql).then(results=>results.at(-1)) : db.query(sql,args);
 return {query,async connect(){return {query,release(){}};}};
}

test('ordered source manifest, distinct billing profile and independently observed additive schema',async t=>{
 const pool=database(t);
 const repo=new PostgresRepository(pool,{expectedDatabase:'postgres'});
 const profile=schemaProfile(full);
 const all=schemaProfile({...full,billing:true});
 assert.deepEqual(all.map(({id})=>id),['001','002','003','004','005','006','007','008']);
 assert.deepEqual(profile.map(({id})=>id),['001','003','004','005','006','007','008']);
 assert.deepEqual(schemaProfile({packageMedia:true}).map(({id})=>id),['001','003','005','006']);
 await Promise.all(all.map(readMigration));
 await assert.rejects(readMigration({...all[0],sha256:'0'.repeat(64)}),{code:'SCHEMA_MANIFEST_MISMATCH'});
 assert.equal((await probeSchema(pool,profile)).compatible,false);
 await repo.migrate({driveVault:true,packageAdmission:true});
 assert.equal((await probeSchema(pool,profile)).compatible,false);
 const first=await repo.migrate(full);
 assert.ok(first.compatible);
 assert.deepEqual(await repo.migrate(full),first);
 assert.deepEqual(await probeSchema(pool,profile),first);
 assert.equal((await probeSchema(pool,all)).compatible,false);
 await pool.query(await readMigration(all[1]));
 assert.ok((await probeSchema(pool,all)).compatible);

 await pool.query('DROP INDEX p22_stage26.capsule_proof_single_running');
 await pool.query('CREATE INDEX capsule_proof_single_running ON p22_stage26.capsule_proof_jobs (state)');
 const broken=await probeSchema(pool,profile);
 assert.equal(broken.compatible,false);
 assert.ok(broken.migrations.find(({id})=>id==='007').missing.some(x=>x.startsWith('index|capsule_proof_single_running|')));
});

test('wrong target and a broken upgrade roll back without a success receipt',async t=>{
 const pool=database(t);
 const wrong=new PostgresRepository(pool,{expectedDatabase:'different'});
 await assert.rejects(wrong.migrate(full),{code:'SCHEMA_TARGET_MISMATCH'});
 const {rows:[empty]}=await pool.query("SELECT to_regnamespace('p22_stage26') IS NULL AS absent");
 assert.equal(empty.absent,true);

 const repo=new PostgresRepository(pool);
 await repo.migrate({packageAdmission:true});
 await pool.query('CREATE TABLE p22_stage26.admin_tracking (wrong integer)');
 await assert.rejects(repo.migrate(full));
 const {rows:[after]}=await pool.query(`
  SELECT to_regclass('p22_stage26.package_media') IS NULL AS media_rolled_back,
   to_regclass('p22_stage26.capsule_proof_jobs') IS NULL AS capsules_rolled_back,
   to_regclass('p22_stage26.package_admissions') IS NOT NULL AS prior_profile_preserved`);
 assert.deepEqual(after,{media_rolled_back:true,capsules_rolled_back:true,prior_profile_preserved:true});
 assert.equal((await probeSchema(pool,schemaProfile(full))).compatible,false);
});
