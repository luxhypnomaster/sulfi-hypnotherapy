import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {RenewableAdmin} from './renewable_admin.mjs';
import {RenewableCatalogRepository} from './renewable_token.mjs';
import {createSpecialRoleRegister,signRoleRecord,verifyRoleRecord,specialRolesDigest} from './special_role_register.mjs';
import {readSpecialRoleSnapshot,reconcileQuarantinedSpecialRoles} from './special_role_sql.mjs';
import {createSpecialRolePublication} from './special_role_publication.mjs';
import {appendSecurityMutation,lockSecurityRevision} from './security_revision.mjs';
import {quarantineRestoredIam} from './restore_quarantine.mjs';
const policy={ownerSubjects:['owner-root']},scope='stage',epoch='e1';
const owner={sub:'o',iid:'oi',sid:'os',rv:1,product:'MASTER'};
const request={requestId:'role-change',accountId:'a',expectedRoleVersion:2,role:'CLIENT',canManageSubordinateRoles:false};
const proof={challengeId:'synthetic',idToken:'synthetic',signature:'synthetic'};
const mutate=(f,q=request)=>f.admin.mutate(owner,{operation:'ROLE_SET',request:q,proof});
const getRole=async(f,uid='a')=>(await f.db.query('SELECT role,role_version,can_manage_subordinate_roles FROM p22_stage26.authority WHERE uid=$1',[uid])).rows[0];
const state=async f=>(await f.db.query("SELECT revision,recovery_status FROM p22_stage26.iam_security_state WHERE scope='global'")).rows[0];
async function fixture(t){
 const db=new PGlite();t.after(()=>db.close());
 for(const path of ['../../sql/001_staging.sql','../../sql/003_installation_authority.sql','../../sql/008_admin_v1.sql','./009_iam_trust_preview.sql','./010_iam_cutover_preview.sql','./012_iam_auth_ephemeral_preview.sql'])await db.exec(await readFile(new URL(path,import.meta.url),'utf8'));
 await db.exec("INSERT INTO p22_stage26.identities VALUES ('o','https://accounts.google.com','owner-root'),('a','https://accounts.google.com','person-a'),('b','https://accounts.google.com','person-b'); INSERT INTO p22_stage26.authority(uid,role,role_version) VALUES ('o','OWNER',1),('a','ADMIN',2),('b','CLIENT',1); INSERT INTO p22_stage26.iam_user_security(uid) VALUES ('o'),('a'),('b'); UPDATE p22_stage26.iam_security_state SET revision=107,recovery_status='READY' WHERE scope='global'; INSERT INTO p22_stage26.installations(iid) VALUES ('oi'); INSERT INTO p22_stage26.installation_security VALUES ('oi',false,1)");
 await db.query("INSERT INTO p22_stage26.iam_installation_identity(iid,product,device_mode,key_id,public_key_spki,key_fingerprint,verification_method,verification_policy_revision,package_name,signer_sha256,verified_at) VALUES ('oi','MASTER','PERSONAL','k',$1,$2,'synthetic',1,'synthetic.package',$2,CURRENT_TIMESTAMP)",[new Uint8Array([1,2,3]),'a'.repeat(64)]);
 await db.exec("INSERT INTO p22_stage26.iam_trust_links(uid,iid,product,device_mode,status,confirmed_at) VALUES ('o','oi','MASTER','PERSONAL','ACTIVE',CURRENT_TIMESTAMP)");
 await db.query("INSERT INTO p22_stage26.iam_session_families(family_id,uid,iid,trust_revision,installation_generation,user_generation,key_version,resume_digest) VALUES ('of','o','oi',1,1,1,1,$1)",['b'.repeat(64)]);
 await db.exec("INSERT INTO p22_stage26.sessions(sid,uid,iid,request_id,expires_at,role_version,scopes,installation_generation) VALUES ('os','o','oi','r',400,1,'[\"client:public\"]',1); INSERT INTO p22_stage26.iam_access_bindings VALUES ('os','of','o','oi')");
 const repository={async transaction(fn){await db.query('BEGIN');try{const r=await fn(db);await db.query('COMMIT');return r;}catch(e){await db.query('ROLLBACK');throw e;}}};
 const snapshot=await repository.transaction(c=>readSpecialRoleSnapshot(c,policy));
 const {privateKey,publicKey}=generateKeyPairSync('ed25519'),cfg={scope,epoch,publicKey},signRecord=r=>signRoleRecord(r,privateKey);
 let envelope=signRecord({version:1,scope,epoch,sequence:'1',previous:'0'.repeat(64),phase:'READY',snapshot,intent:null,publishedAt:100});
 let revisionId='1',floor=verifyRoleRecord(envelope,cfg).digest,failPhase=null,losePhase=null,allow=true;
 const store={read:async()=>({revisionId,envelope:structuredClone(envelope)}),cas:async(r,d,n)=>{
  if(r!==revisionId||d!==verifyRoleRecord(envelope,cfg).digest)return false;
  if(n.record.phase===failPhase){failPhase=null;throw Error('WRITE_FAILED')}
  envelope=structuredClone(n);revisionId=String(Number(revisionId)+1);floor=verifyRoleRecord(envelope,cfg).digest;
  if(n.record.phase===losePhase){losePhase=null;throw Error('LOST_ACK')}
  return true;
 }};
 const register=createSpecialRoleRegister({...cfg,store,signRecord,verifyCurrent:async x=>x.digest===floor,
  authorizePrepare:async()=>true,readSql:()=>repository.transaction(c=>readSpecialRoleSnapshot(c,policy)),
  readCommitted:async()=>null,readArchive:async()=>({scope,epoch,revision:'107',snapshotDigest:specialRolesDigest(snapshot)}),clock:()=>101});
 const publication=createSpecialRolePublication({repository,register,policy,authorizeUse:async()=>allow});
 const catalog=new RenewableCatalogRepository(repository,{...policy,clock:()=>100});
 const stepUp={prepare:async()=>async()=>true,issue:async()=>({synthetic:true})};
 const admin=new RenewableAdmin(repository,{catalog,stepUp,...policy,googleAudience:'synthetic',rolePublication:publication,clock:()=>100});
 return {db,repository,register,publication,admin,original:snapshot,get:()=>structuredClone(envelope),
  fail:phase=>failPhase=phase,lose:phase=>losePhase=phase,deny:()=>allow=false};
}
test('real RenewableAdmin role mutation publishes exact SQL receipt and revision 108; replay does not advance',async t=>{
 const f=await fixture(t);const result=await mutate(f);
 assert.equal(result.changed,true);assert.equal((await getRole(f)).role,'CLIENT');
 assert.equal(String((await state(f)).revision),'108');assert.equal(f.get().record.snapshot.revision,'108');assert.deepEqual(f.get().record.snapshot.roles,[]);
 const rows=(await f.db.query("SELECT payload FROM p22_stage26.receipts WHERE key LIKE 'iam-role-register:%'")).rows;
 assert.equal(rows.length,1);assert.equal(rows[0].payload.pendingDigest,f.get().record.previous);
 await mutate(f);assert.equal(String((await state(f)).revision),'108');assert.equal(f.get().record.sequence,'3');
});
test('real TrustControl USER block is published without altering role identity',async t=>{
 const f=await fixture(t);
 const result=await f.admin.mutate(owner,{operation:'TRUST_SET',request:{scope:'USER',action:'BLOCK',uid:'a',expectedVersion:'1'},proof});
 assert.equal(result.changed,true);assert.equal(f.get().record.snapshot.roles[0].blocked,true);
 assert.equal((await f.db.query("SELECT blocked FROM p22_stage26.iam_user_security WHERE uid='a'")).rows[0].blocked,true);
 assert.equal(f.get().record.snapshot.revision,'108');
});
test('lost PENDING acknowledgement rolls back actual SQL, keeps PENDING, denies new admin use',async t=>{
 const f=await fixture(t);f.lose('PENDING');await assert.rejects(mutate(f),/LOST_ACK/);
 assert.equal((await getRole(f)).role,'ADMIN');assert.equal(String((await state(f)).revision),'107');
 assert.equal(f.get().record.phase,'PENDING');
 await assert.rejects(f.admin.lookup(owner,{by:'accountId',value:'a'}),/REGISTER_PENDING/);
 await assert.rejects(f.publication.reconcilePending(),/REGISTER_COMMIT_UNPROVEN/);
});
test('failed finish leaves real SQL receipt and PENDING; reconcile reads receipt without redispatch',async t=>{
 const f=await fixture(t);f.fail('READY');await assert.rejects(mutate(f),/WRITE_FAILED/);
 assert.equal((await getRole(f)).role,'CLIENT');assert.equal(f.get().record.phase,'PENDING');
 await assert.rejects(f.admin.lookup(owner,{by:'accountId',value:'a'}),/REGISTER_PENDING/);
 await assert.rejects(mutate(f),/REGISTER_PENDING/);
 const op=f.get().record.intent.operationId;
 assert.equal((await f.publication.reconcilePending(op)).status,'PUBLISHED');
 assert.equal(String((await state(f)).revision),'108');
 assert.equal((await f.publication.reconcilePending(op)).status,'PUBLISHED');
});
test('lost READY acknowledgement verifies exact published successor from SQL receipt',async t=>{
 const f=await fixture(t);f.lose('READY');await assert.rejects(mutate(f),/LOST_ACK/);
 assert.equal(f.get().record.phase,'READY');
 const op=(await f.db.query("SELECT payload FROM p22_stage26.receipts WHERE key LIKE 'iam-role-register:%'")).rows[0].payload.operationId;
 assert.equal((await f.publication.reconcilePending(op)).status,'PUBLISHED');
 assert.equal(String((await state(f)).revision),'108');
});
test('ordinary security audit drift refreshes without changing scoped roles; unknown event fails closed',async t=>{
 const f=await fixture(t);
 const advance=eventType=>f.repository.transaction(async c=>{await lockSecurityRevision(c);return appendSecurityMutation(c,{eventType,actorUid:'o',reasonCode:'SYNTHETIC'});});
 await advance('INSTALLATION_LINKED');assert.equal((await f.publication.refresh()).revision,'108');
 assert.deepEqual(f.get().record.snapshot.roles,f.original.roles);
 await advance('UNKNOWN');await assert.rejects(f.publication.refresh(),/REGISTER_SQL_DIVERGENT/);
});
test('ordinary drift before mutation is bridged under lock, missing audit or deny prevents it',async t=>{
 const f=await fixture(t);
 await f.repository.transaction(async c=>{await lockSecurityRevision(c);await appendSecurityMutation(c,{eventType:'LINK_LOGOUT',actorUid:'o',reasonCode:'SYNTHETIC'});});
 await mutate(f);assert.equal(f.get().record.snapshot.revision,'109');
 f.deny();await assert.rejects(f.admin.lookup(owner,{by:'accountId',value:'a'}),/REGISTER_USE_DENIED/);
});
test('pending finish permits only proven unrelated revision drift',async t=>{
 const f=await fixture(t);f.fail('READY');await assert.rejects(mutate(f));
 await f.repository.transaction(async c=>{await lockSecurityRevision(c);await appendSecurityMutation(c,{eventType:'INSTALLATION_LINKED',actorUid:'o',reasonCode:'SYNTHETIC'});});
 assert.equal((await f.publication.reconcilePending()).revision,'109');
 assert.deepEqual(f.get().record.snapshot.roles,[]);
});
const full=async({plan})=>({registerDigest:plan.registerDigest,currentRevision:plan.currentRevision,deniedUids:[]});
test('real SQL restoration applies current role subset, preserves quarantine and monotonic versions',async t=>{
 const f=await fixture(t);
 await mutate(f,{...request,role:'EDITOR'});
 await f.repository.transaction(async c=>{
  await c.query("UPDATE p22_stage26.iam_security_state SET revision=107 WHERE scope='global'");
  await c.query("UPDATE p22_stage26.authority SET role='CLIENT',role_version=6,can_manage_subordinate_roles=false WHERE uid='a'");
  await quarantineRestoredIam(c);
 });
 const apply=()=>reconcileQuarantinedSpecialRoles({repository:f.repository,register:f.register,archiveRef:'old',policy,verifyFullRecovery:full});
 const r=await apply();assert.equal(r.status,'SCOPED_ROLES_RECONCILED_QUARANTINED');assert.equal(r.currentRevision,'108');
 assert.equal((await getRole(f)).role,'EDITOR');assert.equal(String((await getRole(f)).role_version),'7');
 assert.equal((await state(f)).recovery_status,'QUARANTINED');assert.equal(String((await state(f)).revision),'107');
 assert.equal((await apply()).changed,0);
 assert.equal((await f.db.query("SELECT revoked FROM p22_stage26.sessions WHERE sid='os'")).rows[0].revoked,true);
});
test('restore rejects missing full evidence, never resurrects blocked or independently denied rights',async t=>{
 const f=await fixture(t);
 await f.repository.transaction(async c=>{await c.query("UPDATE p22_stage26.authority SET role='CLIENT',role_version=3 WHERE uid='a'");await quarantineRestoredIam(c);});
 const apply=verifyFullRecovery=>reconcileQuarantinedSpecialRoles({repository:f.repository,register:f.register,archiveRef:'old',policy,verifyFullRecovery});
 await assert.rejects(apply(async()=>null),/REGISTER_FULL_RECOVERY_REQUIRED/);
 assert.equal((await getRole(f)).role,'CLIENT');
 const r=await apply(async({plan})=>({registerDigest:plan.registerDigest,currentRevision:plan.currentRevision,deniedUids:['a']}));
 assert.equal(r.denied,1);assert.equal((await getRole(f)).role,'CLIENT');assert.equal((await state(f)).recovery_status,'QUARANTINED');
});
