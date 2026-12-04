import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
const sql = name => readFile(new URL(name,import.meta.url),'utf8');
const migrate = async db => db.exec(await sql('./009_iam_trust_preview.sql'));
async function fixture(t) {
 const db=new PGlite(); t.after(()=>db.close());
 await db.exec(await sql('../../sql/001_staging.sql'));
 await db.exec(await sql('../../sql/003_installation_authority.sql'));
 await db.exec("INSERT INTO p22_stage26.identities VALUES ('a','synthetic','a'),('b','synthetic','b'); INSERT INTO p22_stage26.authority(uid) VALUES ('a'),('b'); INSERT INTO p22_stage26.installations VALUES ('master','a'),('pro','a'),('client','a'); INSERT INTO p22_stage26.installation_security VALUES ('client',true,7)");
 return db;
}
const count=async(db,table)=>Number((await db.query('SELECT count(*) AS n FROM p22_stage26.'+table)).rows[0].n);
async function register(db,iid,product,mode,hex) {
 await db.query("INSERT INTO p22_stage26.iam_installation_identity(iid,product,device_mode,key_id,public_key_spki,key_fingerprint,verification_method,verification_policy_revision,package_name,signer_sha256,verified_at) VALUES($1,$2,$3,$4,$5,$6,'synthetic',1,'synthetic.package',$6,CURRENT_TIMESTAMP)",[iid,product,mode,'key-'+iid,new Uint8Array([1,2,3]),hex.repeat(64)]);
}
async function link(db,uid,iid,product,mode) {
 await db.query("INSERT INTO p22_stage26.iam_trust_links(uid,iid,product,device_mode,status,confirmed_at) VALUES($1,$2,$3,$4,'ACTIVE',CURRENT_TIMESTAMP)",[uid,iid,product,mode]);
}
async function family(db,id,uid,iid,hex) {
 await db.query("INSERT INTO p22_stage26.iam_session_families(family_id,uid,iid,trust_revision,installation_generation,user_generation,key_version,resume_digest) VALUES($1,$2,$3,1,0,1,1,$4)",[id,uid,iid,hex.repeat(64)]);
}
test('preview is additive, repeatable and does not infer cryptographic trust from legacy records',async t=>{
 const db=await fixture(t); await migrate(db); await migrate(db);
 assert.equal(await count(db,'identities'),2);
 assert.equal(await count(db,'installations'),3);
 assert.equal(await count(db,'iam_installation_identity'),0);
 assert.equal(await count(db,'iam_trust_links'),0);
 assert.equal(await count(db,'iam_session_families'),0);
 assert.equal((await db.query("SELECT recovery_status FROM p22_stage26.iam_security_state WHERE scope='global'")).rows[0].recovery_status,'QUARANTINED');
 const old=(await db.query("SELECT blocked,generation FROM p22_stage26.installation_security WHERE iid='client'")).rows[0];
 assert.equal(old.blocked,true); assert.equal(Number(old.generation),7);
 await assert.rejects(link(db,'a','client','CLIENT','PERSONAL'));
});
test('personal links and product binding are constrained; independent products are permitted',async t=>{
 const db=await fixture(t); await migrate(db);
 await assert.rejects(register(db,'master','MASTER','SHARED','a'));
 await register(db,'master','MASTER','PERSONAL','a');
 await assert.rejects(register(db,'client','CLIENT','PERSONAL','a'));
 await register(db,'client','CLIENT','PERSONAL','c');
 await assert.rejects(link(db,'a','master','CLIENT','PERSONAL'));
 await link(db,'a','master','MASTER','PERSONAL');
 await assert.rejects(link(db,'b','master','MASTER','PERSONAL'));
 await link(db,'a','client','CLIENT','PERSONAL');
 await db.exec("UPDATE p22_stage26.iam_trust_links SET status='REVOKED',revoked_at=CURRENT_TIMESTAMP,revision=revision+1 WHERE uid='a' AND iid='master'");
 await link(db,'b','master','MASTER','PERSONAL');
 assert.equal(await count(db,'iam_trust_links'),3);
});
test('shared PRO can retain multiple links but only one non-revoked family per installation',async t=>{
 const db=await fixture(t); await migrate(db); await register(db,'pro','PRO','SHARED','b');
 await link(db,'a','pro','PRO','SHARED'); await link(db,'b','pro','PRO','SHARED');
 await family(db,'fa','a','pro','a');
 await assert.rejects(family(db,'fb','b','pro','b'));
 await db.exec("UPDATE p22_stage26.iam_session_families SET revoked_at=CURRENT_TIMESTAMP WHERE family_id='fa'");
 await family(db,'fb','b','pro','b');
 assert.equal(await count(db,'iam_trust_links'),2);
 assert.equal(await count(db,'iam_session_families'),2);
});
test('policy revisions keep at most one active record per product',async t=>{
 const db=await fixture(t); await migrate(db);
 await db.exec("INSERT INTO p22_stage26.iam_policy_versions(product,revision,policy,active) VALUES ('MASTER',1,'{}',true),('PRO',1,'{}',true)");
 await assert.rejects(db.exec("INSERT INTO p22_stage26.iam_policy_versions(product,revision,policy,active) VALUES ('MASTER',2,'{}',true)"));
});

test('cutover candidate preserves old association for audit but removes ownership from iid anchor',async t=>{
 const db=await fixture(t); await migrate(db);
 const cutover=await sql('./010_iam_cutover_preview.sql');
 await db.exec(cutover); await db.exec(cutover);
 assert.equal(await count(db,'iam_legacy_installation_claims'),3);
 assert.equal(await count(db,'iam_trust_links'),0);
 await db.exec("INSERT INTO p22_stage26.installations(iid) VALUES ('new-pro')");
 await register(db,'new-pro','PRO','SHARED','d');
 await link(db,'a','new-pro','PRO','SHARED');await link(db,'b','new-pro','PRO','SHARED');
 await assert.rejects(db.exec("UPDATE p22_stage26.iam_installation_identity SET product='MASTER' WHERE iid='new-pro'"));
 assert.equal(await count(db,'iam_trust_links'),2);
});
test('access session cannot be bound to another user or installation',async t=>{
 const db=await fixture(t);await migrate(db);await register(db,'pro','PRO','SHARED','b');
 await link(db,'a','pro','PRO','SHARED');await link(db,'b','pro','PRO','SHARED');await family(db,'fa','a','pro','a');
 await db.exec("INSERT INTO p22_stage26.sessions(sid,uid,iid,request_id,expires_at,role_version,scopes) VALUES ('sb','b','pro','r',100,1,'[]'),('sa','a','pro','r',100,1,'[]')");
 await assert.rejects(db.exec("INSERT INTO p22_stage26.iam_access_bindings VALUES ('sb','fa','b','pro')"));
 await assert.rejects(db.exec("INSERT INTO p22_stage26.iam_access_bindings VALUES ('sb','fa','a','pro')"));
 await db.exec("INSERT INTO p22_stage26.iam_access_bindings VALUES ('sa','fa','a','pro')");
 assert.equal(await count(db,'iam_access_bindings'),1);
});

test('security revisions are unique when present; enrollment challenge and key provenance are constrained',async t=>{
 const db=await fixture(t); await migrate(db);
 await db.exec("UPDATE p22_stage26.iam_security_state SET revision=1 WHERE scope='global'");
 await db.exec("INSERT INTO p22_stage26.iam_security_events(event_id,event_type,security_revision,reason_code) VALUES ('e1','REVOKE',1,'synthetic'),('e2','AUDIT',NULL,'synthetic')");
 await assert.rejects(db.exec("INSERT INTO p22_stage26.iam_security_events(event_id,event_type,security_revision,reason_code) VALUES ('e3','REVOKE',1,'synthetic')"));
 const id='A'.repeat(43),nonce='B'.repeat(43);
 await assert.rejects(db.query("INSERT INTO p22_stage26.iam_enrollment_challenges(challenge_id,nonce,purpose,proposed_iid,requested_product,environment,audience,created_at,expires_at) VALUES($1,$2,'LINK','future','CLIENT','test','p22',100,200)",[id,nonce]));
 await db.query("INSERT INTO p22_stage26.iam_enrollment_challenges(challenge_id,nonce,purpose,proposed_iid,requested_product,environment,audience,created_at,expires_at) VALUES($1,$2,'REGISTER','future','CLIENT','test','p22',100,200)",[id,nonce]);
 assert.equal(await count(db,'iam_enrollment_challenges'),1);
});
