import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {createSpecialRoleRegister,signRoleRecord,verifyRoleRecord,specialRolesDigest,normalizeSpecialRoles} from './special_role_register.mjs';
import {createRoleDocsStore} from './special_role_docs.mjs';
import {readSpecialRoleSnapshot,validateQuarantinedRolePlan} from './special_role_sql.mjs';
const role={uid:'a',issuer:'https://accounts.google.com',subject:'person-a',role:'ADMIN',lead:false,roleVersion:'2',blocked:false};
const snapshot={revision:'107',roles:[role]};
const next={revision:'108',roles:[]};
const actionDigest='a'.repeat(64),operationId='revoke-a';
function fixture(){
 const {privateKey,publicKey}=generateKeyPairSync('ed25519'),scope='stage',epoch='e1';
 const cfg={scope,epoch,publicKey};
 const signRecord=r=>signRoleRecord(r,privateKey);
 let envelope=signRecord({version:1,scope,epoch,sequence:'1',previous:'0'.repeat(64),phase:'READY',snapshot,intent:null,publishedAt:100});
 let revisionId='1',floor=verifyRoleRecord(envelope,cfg).digest,local=snapshot,committed=null,ackLost=false,deny=false,stale=false;
 const store={read:async()=>({revisionId,envelope:structuredClone(envelope)}),cas:async(r,d,n)=>{
  if(r!==revisionId||d!==verifyRoleRecord(envelope,cfg).digest)return false;
  envelope=structuredClone(n);revisionId=String(Number(revisionId)+1);floor=verifyRoleRecord(envelope,cfg).digest;
  if(ackLost)throw Error('LOST_ACK');return true;
 }};
 const register=createSpecialRoleRegister({...cfg,signRecord,store,verifyCurrent:async x=>!stale&&x.digest===floor,
  authorizePrepare:async()=>!deny,readSql:async()=>structuredClone(local),readCommitted:async()=>committed,
  readArchive:async ref=>({scope,epoch,revision:ref==='new'?'108':ref==='ahead'?'109':'107',
    snapshotDigest:ref==='bad'||ref==='new'?'f'.repeat(64):specialRolesDigest(snapshot)}),clock:()=>101});
 return {register,store,cfg,signRecord,commit:async ticket=>{local=next;committed={operationId,actionDigest,pendingDigest:ticket.pendingDigest,snapshot:next}},
  lose:()=>{ackLost=true},deny:()=>{deny=true},stale:()=>{stale=true},diverge:()=>{local=next},get:()=>structuredClone(envelope)};
}
const prep=f=>f.register.prepare({operationId,actionDigest,next});
test('prepare publishes PENDING before SQL; one winner; exact committed proof publishes 108',async()=>{
 const f=fixture(),t=await prep(f);
 assert.equal(t.status,'PREPARED_NOT_AUTHORIZED');assert.equal(f.get().record.phase,'PENDING');
 await assert.rejects(prep(f),/REGISTER_PENDING/);
 await assert.rejects(f.register.planRestore('old'),/REGISTER_PENDING/);
 await f.commit(t);assert.equal((await f.register.finish(operationId)).revision,'108');
 assert.equal(f.get().record.phase,'READY');
 const plan=await f.register.planRestore('old');assert.equal(plan.currentRevision,'108');assert.deepEqual(plan.snapshot.roles,[]);
 assert.equal(plan.status,'SCOPED_PLAN_NOT_AUTHORIZED');
});
test('uncommitted or wrong receipt stays pending; no automatic abort',async()=>{
 const f=fixture();await prep(f);
 await assert.rejects(f.register.finish(operationId),/REGISTER_COMMIT_UNPROVEN/);
 await assert.rejects(f.register.finish('other'),/REGISTER_PENDING_REQUIRED/);
 assert.equal(f.get().record.phase,'PENDING');
});
test('lost prepare response leaves PENDING and denies restore or retry',async()=>{
 const f=fixture();f.lose();await assert.rejects(prep(f),/LOST_ACK/);
 assert.equal(f.get().record.phase,'PENDING');await assert.rejects(prep(f),/REGISTER_PENDING/);
 await assert.rejects(f.register.planRestore('old'),/REGISTER_PENDING/);
});
test('concurrent prepares have only one successful readback',async()=>{
 const f=fixture(),r=await Promise.allSettled([prep(f),prep(f)]);
 assert.equal(r.filter(x=>x.status==='fulfilled').length,1);assert.equal(f.get().record.phase,'PENDING');
});
test('denied prepare and divergent SQL do not publish',async()=>{
 const f=fixture();f.deny();await assert.rejects(prep(f),/REGISTER_DENIED/);assert.equal(f.get().record.phase,'READY');
 const g=fixture();g.diverge();await assert.rejects(prep(g),/REGISTER_SQL_DIVERGENT/);assert.equal(g.get().record.phase,'READY');
});
test('daily refresh preserves semantic revision and advances record sequence',async()=>{
 const f=fixture();assert.equal((await f.register.refresh()).revision,'107');
 assert.equal(f.get().record.sequence,'2');assert.equal(f.get().record.snapshot.revision,'107');
});
test('restore rejects same revision mismatch, ahead archive and unknown current floor',async()=>{
 const f=fixture();assert.equal((await f.register.planRestore('old')).currentRevision,'107');
 await assert.rejects(f.register.planRestore('bad'),/REGISTER_SAME_REVISION_CONFLICT/);
 await assert.rejects(f.register.planRestore('ahead'),/REGISTER_ARCHIVE_AHEAD/);
 f.stale();await assert.rejects(f.register.planRestore('old'),/REGISTER_CURRENT_UNKNOWN/);
});
test('signature binds scope, revision and complete role payload; owner and duplicates forbidden',()=>{
 const f=fixture(),a=f.get();a.record.snapshot.roles[0].lead=true;
 assert.throws(()=>verifyRoleRecord(a,f.cfg),/REGISTER_SIGNATURE/);
 assert.throws(()=>verifyRoleRecord(f.get(),{...f.cfg,scope:'other'}),/REGISTER_SIGNATURE/);
 assert.throws(()=>normalizeSpecialRoles({revision:'107',roles:[role,role]}),/REGISTER_DUPLICATE/);
 assert.throws(()=>normalizeSpecialRoles({revision:'107',roles:[{...role,role:'OWNER'}]}),/REGISTER_ROLE/);
});
test('Docs adapter pins document and requiredRevisionId; verifies exact readback',async()=>{
 const f=fixture();let envelope=f.get(),version='r1',writes=0;
 const documentId='doc-test';
 const getDocument=async()=>{const raw=JSON.stringify(envelope)+'\n';return {documentId,revisionId:version,body:{content:[{startIndex:0,endIndex:1,sectionBreak:{}},{startIndex:1,endIndex:1+raw.length,paragraph:{elements:[{textRun:{content:raw}}]}}]}}};
 const store=createRoleDocsStore({...f.cfg,documentId,getDocument,verifyPrivateScope:async id=>id===documentId,
  batchUpdate:async(id,b)=>{assert.equal(id,documentId);assert.equal(b.writeControl.requiredRevisionId,version);
   assert.equal(b.requests[0].deleteContentRange.range.endIndex,JSON.stringify(envelope).length+1);
   envelope=JSON.parse(b.requests[1].insertText.text);version='r2';writes++;return {documentId}}});
 const old=await store.read(),r=old.envelope.record;
 const candidate=f.signRecord({...r,sequence:'2',previous:old.digest,publishedAt:101});
 assert.equal(await store.cas(old.revisionId,old.digest,candidate),true);
 assert.equal((await store.read()).revisionId,'r2');assert.equal(writes,1);
 await assert.rejects(store.cas(old.revisionId,old.digest,candidate),/REGISTER_DOC_CONFLICT/);
});
test('Docs denies missing private scope before reading',async()=>{
 const f=fixture(),store=createRoleDocsStore({...f.cfg,documentId:'doc-test',verifyPrivateScope:async()=>false,
  getDocument:async()=>assert.fail('read'),batchUpdate:async()=>assert.fail('write')});
 await assert.rejects(store.read(),/REGISTER_DOC_SCOPE/);
});
test('R1 SQL projection and quarantined validation do not change global revision or grant roles',async t=>{
 const db=new PGlite();t.after(()=>db.close());
 for(const path of ['../../sql/001_staging.sql','../../sql/003_installation_authority.sql','../../sql/008_admin_v1.sql','./009_iam_trust_preview.sql']){
  await db.exec(await readFile(new URL(path,import.meta.url),'utf8'));
 }
 await db.exec("INSERT INTO p22_stage26.identities VALUES ('a','https://accounts.google.com','person-a'); INSERT INTO p22_stage26.authority(uid,role,role_version) VALUES ('a','ADMIN',2); UPDATE p22_stage26.iam_security_state SET revision=107,recovery_status='READY' WHERE scope='global'");
 await db.query('BEGIN');
 const local=await readSpecialRoleSnapshot(db,{ownerSubjects:['owner-root']});
 await db.query('COMMIT');assert.deepEqual(local,snapshot);
 await db.exec("UPDATE p22_stage26.authority SET role='CLIENT',role_version=3; UPDATE p22_stage26.iam_security_state SET recovery_status='QUARANTINED' WHERE scope='global'");
 const f=fixture(),plan=await f.register.planRestore('old');
 await db.query('BEGIN');const verified=await validateQuarantinedRolePlan(db,plan,{ownerSubjects:['owner-root']});await db.query('COMMIT');
 assert.equal(verified.status,'SCOPED_PLAN_VALIDATED_QUARANTINED');
 const state=(await db.query("SELECT revision,recovery_status FROM p22_stage26.iam_security_state WHERE scope='global'")).rows[0];
 assert.equal(String(state.revision),'107');assert.equal(state.recovery_status,'QUARANTINED');
 assert.equal((await db.query("SELECT role FROM p22_stage26.authority WHERE uid='a'")).rows[0].role,'CLIENT');
});
