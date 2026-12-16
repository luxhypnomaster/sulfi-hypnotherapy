import test from 'node:test';
import assert from 'node:assert/strict';
import {rehearseCleanNamespace} from '../../scripts/alchemist/p22-clean-maintenance-fixture.mjs';
test('rollback-only rehearsal on disposable PostgreSQL', {skip:!process.env.P22_CLEAN_FIXTURE_URL}, async()=>{
 const {Client}=await import('pg');
 const c=new Client({connectionString:process.env.P22_CLEAN_FIXTURE_URL});
 await c.connect();
 try{
  const {rows:[db]}=await c.query('SELECT current_database() AS database');
  assert.match(db.database,/^p22_fixture_[a-z0-9_]+$/);
  await c.query('CREATE SCHEMA p22_stage26');
  await c.query('CREATE TABLE p22_stage26.drive_oauth_vault (ciphertext text NOT NULL)');
  await c.query("INSERT INTO p22_stage26.drive_oauth_vault VALUES ('synthetic-ciphertext')");
  assert.deepEqual(await rehearseCleanNamespace(c),{state:'REHEARSAL_PASS',vaultPreserved:true,namespaceAbsent:true});
  assert.equal((await c.query('SELECT ciphertext FROM p22_stage26.drive_oauth_vault')).rows[0].ciphertext,'synthetic-ciphertext');
  assert.equal((await c.query("SELECT 1 FROM pg_namespace WHERE nspname='p22_fixture_retained'")).rows.length,0);
 }finally{await c.end();}
});
test('nonfixture rejected before transaction',async()=>{
 const calls=[];const c={query:async(sql)=>{calls.push(sql);return {rows:[{database:'production'}]};}};
 await assert.rejects(rehearseCleanNamespace(c),/CLEAN_FIXTURE_ONLY/);
 assert.equal(calls.length,1);
});
