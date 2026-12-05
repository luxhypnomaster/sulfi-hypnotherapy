import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {PGlite} from '@electric-sql/pglite';
import {handler,start} from '../../compute.mjs';
import {digest} from '../../core/contracts.mjs';
import {createP22IamCandidate} from './p22_iam_candidate.mjs';
import {createStrictIamHandler} from './strict_runtime.mjs';
import {RenewableTokenCodec} from './renewable_token.mjs';
import {signRoleRecord,verifyRoleRecord,specialRolesDigest} from './special_role_register.mjs';
import {captureR1RoleArchiveEvidence} from './special_role_sql.mjs';
import {quarantineRestoredIam} from './restore_quarantine.mjs';
const scope='stage',epoch='e1',documentId='doc-synthetic';
async function fixture(t){
 const db=new PGlite();t.after(()=>db.close());
 for(const path of ['../../sql/001_staging.sql','../../sql/003_installation_authority.sql','../../sql/005_package_admission.sql','../../sql/006_package_media.sql','../../sql/007_capsules_v2.sql','../../sql/008_admin_v1.sql','./009_iam_trust_preview.sql','./010_iam_cutover_preview.sql','./011_iam_operations_preview.sql','./012_iam_auth_ephemeral_preview.sql'])await db.exec(await readFile(new URL(path,import.meta.url),'utf8'));
 await db.exec("INSERT INTO p22_stage26.identities VALUES ('o','https://accounts.google.com','owner-root'),('a','https://accounts.google.com','person-a'); INSERT INTO p22_stage26.authority(uid,role,role_version) VALUES ('o','OWNER',1),('a','ADMIN',2); INSERT INTO p22_stage26.iam_user_security(uid) VALUES ('o'),('a'); UPDATE p22_stage26.iam_security_state SET revision=107,recovery_status='READY' WHERE scope='global'; INSERT INTO p22_stage26.installations(iid) VALUES ('oi'); INSERT INTO p22_stage26.installation_security VALUES ('oi',false,1)");
 const ownerSubjects=['owner-root'];
 await db.query("INSERT INTO p22_stage26.iam_installation_identity(iid,product,device_mode,key_id,public_key_spki,key_fingerprint,verification_method,verification_policy_revision,package_name,signer_sha256,verified_at) VALUES ('oi','MASTER','PERSONAL','k',$1,$2,'ANDROID_KEY_ATTESTATION_V1',1,'synthetic.master',$2,CURRENT_TIMESTAMP)",[new Uint8Array([1,2,3]),'a'.repeat(64)]);
 await db.exec("INSERT INTO p22_stage26.iam_trust_links(uid,iid,product,device_mode,status,confirmed_at) VALUES ('o','oi','MASTER','PERSONAL','ACTIVE',CURRENT_TIMESTAMP)");
 await db.query("INSERT INTO p22_stage26.iam_session_families(family_id,uid,iid,trust_revision,installation_generation,user_generation,key_version,resume_digest) VALUES ('of','o','oi',1,1,1,1,$1)",['b'.repeat(64)]);
 await db.exec("INSERT INTO p22_stage26.sessions(sid,uid,iid,request_id,expires_at,role_version,scopes,installation_generation) VALUES ('os','o','oi','r',400,1,'[\"client:public\"]',1); INSERT INTO p22_stage26.iam_access_bindings VALUES ('os','of','o','oi')");
 const catalog={scope:'client:public',catalogRevision:1,items:[]},snapshotHash=digest(catalog),snapshotId='sha256-'+snapshotHash,head={scope:'client:public',catalogRevision:1,snapshotHash,snapshotId};
 await db.query("INSERT INTO p22_stage26.snapshots VALUES($1,'client:public',$2,$3)",[snapshotId,snapshotHash,catalog]);
 await db.query("INSERT INTO p22_stage26.heads VALUES('client:public',1,$1,$2)",[snapshotHash,head]);
 const snapshot={revision:'107',roles:[{uid:'a',issuer:'https://accounts.google.com',subject:'person-a',role:'ADMIN',lead:false,roleVersion:'2',blocked:false}]};
 const {privateKey,publicKey}=generateKeyPairSync('ed25519'),cfg={scope,epoch,publicKey},signRecord=r=>signRoleRecord(r,privateKey);
 let envelope=signRecord({version:1,scope,epoch,sequence:'1',previous:'0'.repeat(64),phase:'READY',snapshot,intent:null,publishedAt:100});
 let revisionId='1',floor=verifyRoleRecord(envelope,cfg).digest,reads=0,writeCount=0,allow=true,healthy=true;
 const setEnvelope=e=>{envelope=e;revisionId=String(Number(revisionId)+1);floor=verifyRoleRecord(e,cfg).digest;};
 const document={documentId,verifyPrivateScope:async id=>id===documentId,getDocument:async id=>{
  reads++;assert.equal(id,documentId);const raw=JSON.stringify(envelope)+'\n';
  return {documentId,revisionId,body:{content:[{startIndex:1,endIndex:1+raw.length,paragraph:{elements:[{textRun:{content:raw}}]}}]}};
 },batchUpdate:async(id,b)=>{
  assert.equal(id,documentId);assert.equal(b.writeControl.requiredRevisionId,revisionId);
  setEnvelope(JSON.parse(b.requests[1].insertText.text));writeCount++;return {documentId};
 }};
 const runtime={environment:'test',audience:'p22',googleAudience:'synthetic.apps.googleusercontent.com',ownerSubjects,
  buildPolicy:{revision:1,builds:[{product:'MASTER',packageName:'synthetic.master',signerSha256:'a'.repeat(64),minVersionCode:'1'}]},
  sessionKey:Buffer.alloc(32,8),legacySessionKey:Buffer.alloc(32,9),rateKey:Buffer.alloc(32,7),
  ratePolicies:Object.fromEntries(['ENROLL_ISSUE','ENROLL_COMPLETE','RESUME_ISSUE','RESUME_COMPLETE','STEPUP_ISSUE','STEPUP_COMPLETE'].map(a=>[a,{windowSec:60,perPeer:20,global:100}])),
  javaPath:'/synthetic/java',classpath:'/synthetic/lib/*',peerFromRequest:r=>r.socket.remoteAddress,clock:()=>100};
 const expectedDatabase=(await db.query('SELECT current_database() AS database')).rows[0].database;
 const pool={connect:async()=>({query:db.query.bind(db),release:()=>{}})};
 const config={mode:'CONTROLLED',pool,expectedDatabase,scope,epoch,document,publicKey,signRecord,
  verifyCurrent:async x=>x.digest===floor,authorizePrepare:async()=>true,authorizeUse:async()=>allow,
  verifyArchive:async()=>({scope,epoch,revision:'107',snapshotDigest:specialRolesDigest(snapshot)}),
  verifyFullRecovery:async({plan})=>({registerDigest:plan.registerDigest,currentRevision:plan.currentRevision,deniedUids:[]}),
  verifyStartup:async({client,...p})=>healthy?{...p,securityDigest:'f'.repeat(64),pending:false,verified:true}:null,runtime,clock:()=>101};
 const candidate=createP22IamCandidate(config);
 const token=new RenewableTokenCodec({key:runtime.sessionKey,legacyKey:runtime.legacySessionKey,environment:'test',clock:runtime.clock}).issue({uid:'o',iid:'oi',sid:'os',roleVersion:1,product:'MASTER',scopes:['client:public'],expiresAt:400});
 const server=createServer(handler({iamR1:candidate}));server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
 const url='http://127.0.0.1:'+server.address().port;
 const call=async(path,body,method='POST',bearer=token)=>{
  const response=await fetch(url+path,{method,headers:{'Content-Type':'application/json',Authorization:'Bearer '+bearer},
   ...(method==='POST'?{body:JSON.stringify(body??{})}:{})});
  return {status:response.status,body:await response.json()};
 };
 return {db,config,runtime,candidate,call,head,snapshot,reads:()=>reads,writes:()=>writeCount,deny:()=>allow=false,unhealthy:()=>healthy=false,
  pending:()=>{const r=envelope.record;setEnvelope(signRecord({...r,sequence:'2',previous:floor,phase:'PENDING',intent:{operationId:'op',actionDigest:'a'.repeat(64),next:{revision:'108',roles:[]}}}));}};
}
test('P22 exclusive profile is closed before private admission; liveness does not read Drive; no legacy fallback',async t=>{
 const f=await fixture(t);assert.equal((await f.call('/healthz',null,'GET')).status,200);assert.equal(f.reads(),0);
 assert.equal((await f.call('/readyz',null,'GET')).status,503);assert.equal(f.reads(),0);
 assert.equal((await f.call('/_iam/r1/catalog/head',{scope:'client:public'})).status,503);
 assert.throws(()=>handler({iamR1:f.candidate,enabled:true}),/IAM_R1_PROFILE_CONFLICT/);
 await assert.rejects(start({P22_IAM_R1:'enabled'}),{code:'IAM_R1_HOSTED_ADMISSION_REQUIRED'});
 assert.equal((await f.candidate.admit()).status,'CONTROLLED_ADMITTED');
 assert.equal((await f.call('/readyz',null,'GET')).status,200);
 for(const path of ['/_staging/session/google','/_staging/catalog/publish','/_staging/admin/overview','/_staging/transfer/admit','/_staging/ops/migrate','/_staging/admin/backup/restore','/_iam/r1/restore'])assert.equal((await f.call(path,{})).status,404);
 const reads=f.reads();assert.deepEqual((await f.call('/_iam/r1/catalog/head',{scope:'client:public'})).body.head,f.head);
 assert.equal(f.reads(),reads);
 assert.equal((await f.call('/_iam/r1/admin/lookup',{by:'accountId',value:'a'})).body.accounts[0].role,'ADMIN');
 assert.ok(f.reads()>reads);
});
test('P22 strict admin requires publication; current deny and pending deny actual HTTP administrative path',async t=>{
 const f=await fixture(t);
 assert.throws(()=>createStrictIamHandler({...f.runtime,repository:{transaction:async()=>{}},enabled:true,adminEnabled:true}),/REGISTER_PUBLICATION_REQUIRED/);
 await f.candidate.admit();f.deny();
 assert.equal((await f.call('/_iam/r1/admin/lookup',{by:'accountId',value:'a'})).status,503);
 f.pending();assert.equal((await f.call('/_iam/r1/admin/lookup',{by:'accountId',value:'a'})).status,503);
 assert.equal((await f.call('/readyz',null,'GET')).status,503);
 assert.equal((await f.call('/_iam/r1/catalog/head',{scope:'client:public'})).status,503);
});
test('startup checks exact target and current external proof; quarantine cannot be opened through readiness',async t=>{
 const f=await fixture(t);
 const wrong=createP22IamCandidate({...f.config,expectedDatabase:'wrong-db'});
 await assert.rejects(wrong.admit(),{code:'SCHEMA_TARGET_MISMATCH'});
 f.unhealthy();await assert.rejects(f.candidate.admit(),/IAM_R1_STARTUP_PROOF_REQUIRED/);
 await f.db.exec("UPDATE p22_stage26.iam_security_state SET recovery_status='QUARANTINED' WHERE scope='global'");
 await assert.rejects(f.candidate.admit(),{code:'IAM_RECOVERY_CLOSED'});
 assert.equal((await f.call('/readyz',null,'GET')).status,503);
});
test('native Docs transport composition refreshes exact scoped snapshot; archive evidence is captured before quarantine',async t=>{
 const f=await fixture(t);await f.candidate.admit();
 assert.equal((await f.candidate.refresh()).revision,'107');assert.equal(f.writes(),1);
 await f.db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
 const archived=await captureR1RoleArchiveEvidence(f.db,{scope,epoch,ownerSubjects:f.runtime.ownerSubjects});
 await f.db.query('COMMIT');
 assert.deepEqual(archived,{scope,epoch,revision:'107',snapshotDigest:specialRolesDigest(f.snapshot)});
 await f.db.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
 await f.db.exec("UPDATE p22_stage26.authority SET role='CLIENT',role_version=3 WHERE uid='a'");
 await quarantineRestoredIam(f.db);await f.db.query('COMMIT');
 const restored=await f.candidate.restore('old-archive');
 assert.equal(restored.status,'SCOPED_ROLES_RECONCILED_QUARANTINED');
 assert.equal((await f.db.query("SELECT role FROM p22_stage26.authority WHERE uid='a'")).rows[0].role,'ADMIN');
 assert.equal((await f.db.query("SELECT recovery_status FROM p22_stage26.iam_security_state WHERE scope='global'")).rows[0].recovery_status,'QUARANTINED');
 assert.equal((await f.call('/readyz',null,'GET')).status,503);
 assert.equal((await f.call('/_iam/r1/catalog/head',{scope:'client:public'})).status,503);
});
