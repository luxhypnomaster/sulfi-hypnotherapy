import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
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
import {PostgresRepository} from '../../adapters/postgres.mjs';
import {createRoleDocsStore} from './special_role_docs.mjs';
import {createSpecialRoleRegister} from './special_role_register.mjs';
import {createSpecialRolePublication} from './special_role_publication.mjs';
import {readSpecialRoleSnapshot} from './special_role_sql.mjs';
import {createP22Application} from './p22_application.mjs';
import {StepUpRepository,stepUpProofBytes} from './stepup_repository.mjs';
import {RenewableCatalogRepository} from './renewable_token.mjs';
import {RenewableGateway} from './renewable_gateway.mjs';
import {AndroidBuildPolicy} from './android_build_policy.mjs';
import {opaqueProof,resumeDigest,parseInstallationKey,resumeTranscript} from './resume_crypto.mjs';
import {appendSecurityMutation,lockSecurityRevision} from './security_revision.mjs';
import {driveFixture,hash} from '../../test/fixtures/drive_capsule_v2.mjs';
import {unpack} from '../../test/fixtures/synthetic_zip.mjs';
const scope='stage',epoch='e1',documentId='doc-synthetic';
async function fixture(t,{app=false}={}){
 const db=new PGlite();t.after(()=>db.close());
 for(const path of ['../../sql/001_staging.sql','../../sql/003_installation_authority.sql','../../sql/005_package_admission.sql','../../sql/006_package_media.sql','../../sql/007_capsules_v2.sql','../../sql/008_admin_v1.sql','./009_iam_trust_preview.sql','./010_iam_cutover_preview.sql','./011_iam_operations_preview.sql','./012_iam_auth_ephemeral_preview.sql'])await db.exec(await readFile(new URL(path,import.meta.url),'utf8'));
 await db.exec("INSERT INTO p22_stage26.identities VALUES ('o','https://accounts.google.com','owner-root'),('a','https://accounts.google.com','person-a'); INSERT INTO p22_stage26.authority(uid,role,role_version) VALUES ('o','OWNER',1),('a','ADMIN',2); INSERT INTO p22_stage26.iam_user_security(uid) VALUES ('o'),('a'); UPDATE p22_stage26.iam_security_state SET revision=107,recovery_status='READY' WHERE scope='global'; INSERT INTO p22_stage26.installations(iid) VALUES ('oi'); INSERT INTO p22_stage26.installation_security VALUES ('oi',false,1)");
 const ownerSubjects=['owner-root'];
 const masterKeys=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),masterDer=masterKeys.publicKey.export({format:'der',type:'spki'});
 const masterFingerprint=parseInstallationKey(masterDer.toString('base64url')).fingerprint;
 await db.query("INSERT INTO p22_stage26.iam_installation_identity(iid,product,device_mode,key_id,public_key_spki,key_fingerprint,verification_method,verification_policy_revision,package_name,signer_sha256,verified_at) VALUES ('oi','MASTER','PERSONAL','k',$1,$2,'ANDROID_KEY_ATTESTATION_V1',1,'synthetic.master',$3,CURRENT_TIMESTAMP)",[new Uint8Array(masterDer),masterFingerprint,'a'.repeat(64)]);
 await db.exec("INSERT INTO p22_stage26.iam_trust_links(uid,iid,product,device_mode,status,confirmed_at) VALUES ('o','oi','MASTER','PERSONAL','ACTIVE',CURRENT_TIMESTAMP)");
 await db.query("INSERT INTO p22_stage26.iam_session_families(family_id,uid,iid,trust_revision,installation_generation,user_generation,key_version,resume_digest) VALUES ('of','o','oi',1,1,1,1,$1)",['b'.repeat(64)]);
 await db.exec("INSERT INTO p22_stage26.sessions(sid,uid,iid,request_id,expires_at,role_version,scopes,installation_generation) VALUES ('os','o','oi','r',400,1,'[\"client:public\"]',1); INSERT INTO p22_stage26.iam_access_bindings VALUES ('os','of','o','oi')");
 const catalog={schemaVersion:1,scope:'client:public',catalogRevision:1,createdAt:new Date(100000).toISOString(),items:[]},snapshotHash=digest(catalog),snapshotId='sha256-'+snapshotHash,head={scope:'client:public',catalogRevision:1,snapshotHash,snapshotId};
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
 let now=100;const drive=driveFixture(()=>now),clientKeys=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),clientSecret=opaqueProof();
 if(app){
  const der=clientKeys.publicKey.export({format:'der',type:'spki'}),fingerprint=parseInstallationKey(der.toString('base64url')).fingerprint;
  await db.exec("INSERT INTO p22_stage26.identities VALUES ('c','https://accounts.google.com','person-c'); INSERT INTO p22_stage26.authority(uid) VALUES ('c'); INSERT INTO p22_stage26.iam_user_security(uid) VALUES ('c'); INSERT INTO p22_stage26.installations(iid) VALUES ('ci'); INSERT INTO p22_stage26.installation_security VALUES ('ci',false,1); INSERT INTO p22_stage26.admin_tracking VALUES('client:public',1000)");
  await db.query("INSERT INTO p22_stage26.iam_installation_identity(iid,product,device_mode,key_id,public_key_spki,key_fingerprint,verification_method,verification_policy_revision,package_name,signer_sha256,verified_at) VALUES ('ci','CLIENT','PERSONAL','ck',$1,$2,'ANDROID_KEY_ATTESTATION_V1',1,'synthetic.client',$3,CURRENT_TIMESTAMP)",[new Uint8Array(der),fingerprint,'c'.repeat(64)]);
  await db.exec("INSERT INTO p22_stage26.iam_trust_links(uid,iid,product,device_mode,status,confirmed_at) VALUES ('c','ci','CLIENT','PERSONAL','ACTIVE',CURRENT_TIMESTAMP)");
  await db.query("INSERT INTO p22_stage26.iam_session_families(family_id,uid,iid,trust_revision,installation_generation,user_generation,key_version,resume_digest) VALUES ('cf','c','ci',1,1,1,1,$1)",[resumeDigest(clientSecret)]);
  await db.exec("INSERT INTO p22_stage26.sessions(sid,uid,iid,request_id,expires_at,role_version,scopes,installation_generation) VALUES ('cs','c','ci','cr',400,1,'[\"client:public\"]',1); INSERT INTO p22_stage26.iam_access_bindings VALUES ('cs','cf','c','ci')");
 }
 const runtime={environment:'test',audience:'p22',googleAudience:'synthetic.apps.googleusercontent.com',ownerSubjects,
  buildPolicy:{revision:1,builds:[{product:'MASTER',packageName:'synthetic.master',signerSha256:'a'.repeat(64),minVersionCode:'1'},{product:'CLIENT',packageName:'synthetic.client',signerSha256:'c'.repeat(64),minVersionCode:'1'}]},
  sessionKey:Buffer.alloc(32,8),legacySessionKey:Buffer.alloc(32,9),rateKey:Buffer.alloc(32,7),
  ratePolicies:Object.fromEntries(['ENROLL_ISSUE','ENROLL_COMPLETE','RESUME_ISSUE','RESUME_COMPLETE','STEPUP_ISSUE','STEPUP_COMPLETE'].map(a=>[a,{windowSec:60,perPeer:20,global:100}])),
  javaPath:'/synthetic/java',classpath:'/synthetic/lib/*',peerFromRequest:r=>r.socket.remoteAddress,clock:()=>now};
 const expectedDatabase=(await db.query('SELECT current_database() AS database')).rows[0].database;
 const pool={connect:async()=>({query:db.query.bind(db),release:()=>{}})};
 const config={mode:'CONTROLLED',pool,expectedDatabase,scope,epoch,document,publicKey,signRecord,
  verifyCurrent:async x=>x.digest===floor,authorizePrepare:async()=>true,authorizeUse:async()=>allow,
  verifyArchive:async()=>({scope,epoch,revision:'107',snapshotDigest:specialRolesDigest(snapshot)}),
  verifyFullRecovery:async({plan})=>({registerDigest:plan.registerDigest,currentRevision:plan.currentRevision,deniedUids:[]}),
  verifyStartup:async({client,...p})=>healthy?{...p,securityDigest:'f'.repeat(64),pending:false,verified:true}:null,runtime,clock:()=>101};
 const applicationConfig=app?{store:async()=>drive.store,mediaKey:Buffer.alloc(32,6),eventsEnabled:true}:null;
 config.applicationConfig=applicationConfig;
 const candidate=createP22IamCandidate(config);
 const codec=new RenewableTokenCodec({key:runtime.sessionKey,legacyKey:runtime.legacySessionKey,environment:'test',clock:runtime.clock});
 const token=codec.issue({uid:'o',iid:'oi',sid:'os',roleVersion:1,product:'MASTER',scopes:['client:public'],expiresAt:400});
 const server=createServer(handler({iamR1:candidate}));server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
 const url='http://127.0.0.1:'+server.address().port;
 const call=async(path,body,method='POST',bearer=token)=>{
  const response=await fetch(url+path,{method,headers:{'Content-Type':'application/json',Authorization:'Bearer '+bearer},
   ...(method==='POST'?{body:JSON.stringify(body??{})}:{})});
  return {status:response.status,body:await response.json()};
 };
 let gateway=null,clientToken=null;
 const actual=new PostgresRepository(pool,{expectedDatabase,clock:runtime.clock});
 const repository={transaction:fn=>actual.transaction(fn)};
 if(app){
  clientToken=codec.issue({uid:'c',iid:'ci',sid:'cs',roleVersion:1,product:'CLIENT',scopes:['client:public'],expiresAt:400});
  const buildPolicy=new AndroidBuildPolicy(runtime.buildPolicy),assertCurrentBuildPolicy=buildPolicy.assertCurrent.bind(buildPolicy);
  const catalog=new RenewableCatalogRepository(repository,{ownerSubjects,assertCurrentBuildPolicy,clock:runtime.clock});
  const register=createSpecialRoleRegister({...cfg,signRecord,store:createRoleDocsStore({...document,...cfg}),verifyCurrent:config.verifyCurrent,
   authorizePrepare:config.authorizePrepare,readSql:()=>repository.transaction(c=>readSpecialRoleSnapshot(c,{ownerSubjects})),
   readCommitted:async()=>null,readArchive:config.verifyArchive,clock:config.clock});
  const publication=createSpecialRolePublication({repository,register,policy:{ownerSubjects},authorizeUse:config.authorizeUse});
  // Real StepUpRepository, P-256 proof and nonce checks. Only the Google
  // identity transport is synthetic in this separate controlled gateway.
  const stepUp=new StepUpRepository(repository,{environment:'test',audience:'p22',googleAudience:runtime.googleAudience,
   assertCurrentBuildPolicy,admitAttempt:async()=>true,clock:runtime.clock,verifyGoogle:async({idToken,expectedNonce,audience})=>{
    assert.equal(idToken,'synthetic.token.proof');
    return {iss:'https://accounts.google.com',aud:audience,sub:'owner-root',nonce:expectedNonce,emailVerified:true,iat:now,exp:now+60};
   }});
  const application=createP22Application({...applicationConfig,repository,catalog,rolePublication:publication,stepUp,ownerSubjects,
   googleAudience:runtime.googleAudience,clock:runtime.clock,sessionKey:runtime.sessionKey});
  gateway=new RenewableGateway({enrollment:{},resume:{},codec,catalog,rateGate:{admit:async()=>true},application});
 }
 const invoke=(path,body,bearer=token)=>gateway.handle({method:'POST',path,body,bearer,trustedPeer:'test'});
 async function prepareEffect(path,request){
  const ch=await invoke('/_iam/r1/p22/stepup',{path,requestHash:digest(request)});
  const idToken='synthetic.token.proof',signature=sign('sha256',stepUpProofBytes(ch,idToken),masterKeys.privateKey).toString('base64url');
  return {request,proof:{challengeId:ch.challengeId,idToken,signature}};
 }
 const effect=async(path,request)=>invoke(path,await prepareEffect(path,request));
 async function renewClient(){
  const issue=await call('/_iam/r1/resume/challenge',{familyId:'cf',secret:clientSecret});
  assert.equal(issue.status,200,JSON.stringify(issue.body));
  const ch=issue.body,signature=sign('sha256',resumeTranscript(ch),clientKeys.privateKey).toString('base64url');
  const renewed=await call('/_iam/r1/resume/complete',{familyId:'cf',challengeId:ch.challengeId,secret:clientSecret,signature});
  assert.equal(renewed.status,200,JSON.stringify(renewed.body));return renewed.body.token;
 }
 return {db,config,runtime,candidate,call,head,snapshot,token,clientToken,drive,repository,invoke,prepareEffect,effect,renewClient,setClock:v=>now=v,
  reads:()=>reads,writes:()=>writeCount,deny:()=>allow=false,unhealthy:()=>healthy=false,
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

const p22=s=>'/_iam/r1/p22/'+s,publicScope='client:public';
const packet=(operationId,direction,files,snapshotId,root)=>{
 const manifest={schemaVersion:1,files,...(root?{root}:{})};
 return {operationId,direction,manifestHash:digest(manifest),manifest,...(snapshotId?{snapshotId}:{})};
};
const ref=(p,file)=>({operationId:p.operationId,manifestHash:p.manifestHash,contentId:file.contentId,revisionId:file.revisionId});
const packageRef=p=>({operationId:p.operationId,manifestHash:p.manifestHash});
const expect=async(f,path,q,bearer=f.token,status=200)=>{
 const r=await f.call(p22(path),q,'POST',bearer);assert.equal(r.status,status,path+': '+JSON.stringify(r.body));return r.body;
};
async function send(f,p,byHash){
 for(const file of p.manifest.files){
  const fileRef=ref(p,file),bytes=byHash[file.sha256];
  const offer=await expect(f,'transfer/open-upload',fileRef);
  assert.ok(!JSON.stringify(offer).includes('session_crd'));
  await expect(f,'transfer/upload-chunk',{...fileRef,offset:0,bytes:bytes.toString('base64')});
  assert.equal((await expect(f,'transfer/commit-upload',fileRef)).verified,true);
 }
 return f.effect(p22('transfer/finish-package'),packageRef(p));
}
const snap=(revision,items)=>({schemaVersion:1,scope:publicScope,catalogRevision:revision,createdAt:new Date(100000+revision).toISOString(),items});
test('P22 R1 ordinary transfer stays pinned through TTL, HEAD and role-version changes; security denial and old token stop bytes',async t=>{
 const f=await fixture(t,{app:true});await f.candidate.admit();
 const bytes=Buffer.from('controlled audio bytes'),file={contentId:'track-a',revisionId:'r1',sha256:hash(bytes),byteLength:bytes.length,mime:'audio/wav'};
 const up=packet('upload-a','upload',[file]);
 await expect(f,'transfer/admit',up,f.token,403);
 await expect(f,'transfer/admit',up,f.clientToken,403);
 const proof=await f.prepareEffect(p22('transfer/admit'),up);
 await assert.rejects(f.invoke(p22('transfer/admit'),{...proof,request:{...up,operationId:'different'}}),{code:'IAM_STEP_UP_REQUIRED'});
 assert.equal((await f.invoke(p22('transfer/admit'),proof)).state,'admitted');
 await assert.rejects(f.invoke(p22('transfer/admit'),proof),{code:'IAM_STEP_UP_REQUIRED'});
 const receipt=await send(f,up,{[file.sha256]:bytes});assert.equal(receipt.verified,true);
 const head=await f.effect(p22('catalog/publish-committed'),{requestId:'publish-a',snapshot:snap(2,[{...file,dependencies:[],title:'Track'}]),expectedRevision:1});
 assert.equal(head.catalogRevision,2);
 assert.equal((await expect(f,'admin/overview',{})).catalogRevision,2);
 await expect(f,'admin/overview',{},f.clientToken,403);
 const dl=packet('download-a','download',[file],head.snapshotId,{contentId:file.contentId,revisionId:file.revisionId,sha256:file.sha256});
 const observed=f.reads();
 assert.equal((await expect(f,'transfer/admit',dl,f.clientToken)).durable,true);
 assert.equal((await expect(f,'transfer/read-chunk',{...ref(dl,file),offset:0,length:3},f.clientToken)).bytes,bytes.subarray(0,3).toString('base64'));
 assert.equal(f.reads(),observed);
 // Ordinary unpublication does not revoke a previously admitted immutable transfer.
 await f.effect(p22('catalog/publish-committed'),{requestId:'publish-empty',snapshot:snap(3,[]),expectedRevision:2});
 await f.db.exec("UPDATE p22_stage26.authority SET role_version=2 WHERE uid='c'");
 f.setClock(100+30*86400);
 await expect(f,'transfer/read-chunk',{...ref(dl,file),offset:3,length:1},f.clientToken,401);
 const renewed=await f.renewClient();
 assert.equal((await expect(f,'transfer/status',{operationId:dl.operationId},renewed)).state,'admitted');
 assert.equal((await expect(f,'transfer/read-chunk',{...ref(dl,file),offset:3,length:bytes.length-3},renewed)).bytes,bytes.subarray(3).toString('base64'));
 const finished=await expect(f,'transfer/finish-package',packageRef(dl),renewed);assert.equal(finished.verified,true);
 await f.repository.transaction(async c=>{
  await lockSecurityRevision(c);
  const rev=await appendSecurityMutation(c,{eventType:'CONTENT_DENIED',actorUid:'o',reasonCode:'SYNTHETIC'});
  await c.query("INSERT INTO p22_stage26.iam_content_denials(pin_kind,pin_hash,security_revision,reason_code) VALUES('BLOB',$1,$2,'SYNTHETIC')",[file.sha256,rev]);
 });
 await expect(f,'transfer/read-chunk',{...ref(dl,file),offset:0,length:1},renewed,403);
 assert.equal(f.drive.counts.reads.length,2);
});
test('P22 R1 V2 publication, course and all-reuse install use actual business code; legacy bypass and pending registry denied',async t=>{
 const f=await fixture(t,{app:true});await f.candidate.admit();
 const raw=await readFile(new URL('../../test/fixtures/capsule-c5/shared.mp3',import.meta.url));
 const zipped=await readFile(new URL('../../test/fixtures/capsule-c4/a.zip',import.meta.url));
 const manifest=JSON.parse((await unpack(zipped)).find(part=>part.name==='manifest.json').data);
 const file={sha256:hash(raw),byteLength:raw.length,mime:'audio/mpeg'};
 const track=manifest.records.audio_assets[0];
 Object.assign(track,{contentHash:file.sha256,filePath:'capsule://'+file.sha256,fileSizeBytes:file.byteLength,format:'mp3'});
 manifest.files=[{path:'blobs/'+file.sha256,sha256:file.sha256,bytes:file.byteLength}];delete manifest.id;manifest.id=digest(manifest);
 const meta={title:'Program X',manifest,files:[file]};
 const planRequest={scope:publicScope,snapshotId:f.head.snapshotId,requestId:'plan-x',contentId:'X',meta};
 const plan=await f.effect(p22('content/v2/upload-plan'),planRequest);
 assert.equal(plan.direction,'upload');
 const sent=await send(f,plan.transfer,{[file.sha256]:raw});
 const finish={scope:publicScope,operationId:plan.operationId,planHash:plan.planHash,transferReceiptId:sent.receiptId};
 await f.effect(p22('content/v2/prepare'),finish);
 const published=await f.effect(p22('content/v2/publish'),{...finish,requestId:'publish-x',expectedRevision:1});
 assert.equal(published.status,'PUBLISHED');
 const programId=plan.meta.roots[0].logicalId;
 const course=await f.effect(p22('course/publish-v2'),{scope:publicScope,courseId:'course-x',requestId:'course-x',
  expectedCatalogRevision:2,expectedCourseRevisionId:null,definition:{title:'Course',annotation:'',description:'',programs:[{stepId:'one',programId,pin:plan.pin}]}});
 const view=await expect(f,'course/get',{scope:publicScope,courseId:'course-x'},f.clientToken);
 assert.equal(view.nextInstallationStepId,'one');
 const downloadRequest={scope:publicScope,snapshotId:course.head.snapshotId,requestId:'download-x',courseId:'course-x',courseRevisionId:course.courseRevisionId,stepId:'one',present:plan.meta.files};
 const down=await expect(f,'content/v2/course-admit',downloadRequest,f.clientToken);
 assert.equal(down.durable,true);assert.equal(down.transfer,null);
 await f.effect(p22('course/publish-v2'),{scope:publicScope,courseId:'course-x',requestId:'course-x-revise',
  expectedCatalogRevision:3,expectedCourseRevisionId:course.courseRevisionId,definition:{title:'Course revised',annotation:'',description:'',programs:[{stepId:'one',programId,pin:plan.pin}]}});
 await f.db.exec("UPDATE p22_stage26.authority SET role_version=2 WHERE uid='c'");
 f.setClock(100+30*86400);
 const renewed=await f.renewClient();
 assert.equal((await expect(f,'content/v2/course-admit',downloadRequest,renewed)).operationId,down.operationId);
 const installed=await expect(f,'content/v2/install',{scope:publicScope,operationId:down.operationId,planHash:down.planHash,transferReceiptId:null,localCommit:{pin:down.pin,files:down.meta.files,atomicCommit:true}},renewed);
 assert.equal(installed.status,'INSTALLED');
 assert.equal((await f.call('/_staging/content/v2/install',{})).status,404);
 assert.equal((await f.call('/_iam/r1/p22/admin/iam-role',{})).status,404);
 assert.equal((await f.call('/_iam/r1/p22/admin/backup/restore',{})).status,404);
});
test('R1 new application routes reject a legacy admission and enforce current registry on admin requests',async t=>{
 const f=await fixture(t,{app:true});await f.candidate.admit();
 const bytes=Buffer.from('legacy'),file={contentId:'legacy-track',revisionId:'r1',sha256:hash(bytes),byteLength:bytes.length,mime:'audio/wav'};
 const up=packet('legacy-upload','upload',[file]);
 await f.db.query("INSERT INTO p22_stage26.package_admissions(uid,iid,operation_id,role_version,installation_generation,direction,manifest_hash,fingerprint,manifest,expires_at) VALUES('o','oi',$1,1,1,'upload',$2,$3,$4,1000)",[up.operationId,up.manifestHash,digest(up),up]);
 await expect(f,'transfer/open-upload',ref(up,file),f.token,403);
 assert.equal(f.drive.counts.allocations,0);
 f.pending();
 await expect(f,'admin/catalog-detail',{},f.token,503);
 assert.deepEqual((await expect(f,'content/v2/capabilities',{scope:publicScope},f.clientToken)).capabilities,['p22.files.v2','p22.courses.v2']);
});
