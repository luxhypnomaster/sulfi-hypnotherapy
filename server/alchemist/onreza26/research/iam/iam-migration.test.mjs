import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
const file=async p=>readFile(new URL(p,import.meta.url),'utf8');
const contract=JSON.parse(await file('./SCHEMA_CONTRACT.json'));
const old=['001_staging.sql','002_billing_cache.sql','003_installation_authority.sql','004_drive_oauth_vault.sql',
 '005_package_admission.sql','006_package_media.sql','007_capsules_v2.sql','008_admin_v1.sql'];
const tableNames=async db=>(await db.query("SELECT tablename FROM pg_tables WHERE schemaname='p22_stage26' AND tablename LIKE 'iam\\_%' ORDER BY tablename")).rows.map(r=>r.tablename);
const expected=contract.migrations.flatMap(m=>m.tables).sort();
test('full legacy profile migration is atomic, repeatable and has exact backup inventory',async t=>{
 const db=new PGlite(); t.after(()=>db.close());
 for(const p of old)await db.exec(await file('../../sql/'+p));
 await db.exec("INSERT INTO p22_stage26.identities VALUES ('legacy','synthetic','legacy'); INSERT INTO p22_stage26.authority(uid) VALUES ('legacy'); INSERT INTO p22_stage26.installations VALUES ('old_i','legacy'); INSERT INTO p22_stage26.sessions(sid,uid,iid,request_id,expires_at,role_version,scopes) VALUES ('old_s','legacy','old_i','login',500,1,'[]'); INSERT INTO p22_stage26.installation_security VALUES ('old_i',true,7)");
 await db.exec("INSERT INTO p22_stage26.package_admissions(uid,iid,operation_id,role_version,installation_generation,direction,manifest_hash,fingerprint,manifest,expires_at) VALUES ('legacy','old_i','old_op',1,7,'download','synthetic','synthetic','{}',900)");
 const scripts=await Promise.all(contract.migrations.map(m=>file('./'+m.file)));
 async function apply(rollback=false){
  await db.exec('BEGIN');
  try{for(const sql of scripts)await db.exec(sql);await db.exec(rollback?'ROLLBACK':'COMMIT');}
  catch(e){await db.exec('ROLLBACK');throw e;}
 }
 await apply(true);
 assert.deepEqual(await tableNames(db),[]);
 assert.equal((await db.query("SELECT uid FROM p22_stage26.installations WHERE iid='old_i'")).rows[0].uid,'legacy');
 assert.equal((await db.query("SELECT revoked FROM p22_stage26.sessions WHERE sid='old_s'")).rows[0].revoked,false);
 await apply();await apply();
 assert.deepEqual(await tableNames(db),expected);
 const classes=Object.values(contract.retention).flat().sort();
 assert.deepEqual(classes,expected);
 assert.equal(new Set(classes).size,classes.length);
 assert.equal((await db.query("SELECT uid FROM p22_stage26.iam_legacy_installation_claims WHERE iid='old_i'")).rows[0].uid,'legacy');
 assert.equal((await db.query("SELECT revoked FROM p22_stage26.sessions WHERE sid='old_s'")).rows[0].revoked,true);
 const install=(await db.query("SELECT blocked,generation FROM p22_stage26.installation_security WHERE iid='old_i'")).rows[0];
 assert.equal(install.blocked,true);assert.equal(Number(install.generation),7);
 assert.equal((await db.query("SELECT operation_id FROM p22_stage26.package_admissions WHERE uid='legacy'")).rows[0].operation_id,'old_op');
 assert.equal((await db.query("SELECT recovery_status FROM p22_stage26.iam_security_state")).rows[0].recovery_status,'QUARANTINED');
 assert.equal(Number((await db.query('SELECT count(*) n FROM p22_stage26.iam_download_bindings')).rows[0].n),0);
});
