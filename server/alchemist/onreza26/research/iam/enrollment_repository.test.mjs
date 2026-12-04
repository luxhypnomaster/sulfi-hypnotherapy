import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {EnrollmentRepository} from './enrollment_repository.mjs';
import {TrustControl} from './trust_control.mjs';
import {RenewableTokenCodec,RenewableCatalogRepository} from './renewable_token.mjs';
import {RenewableGateway} from './renewable_gateway.mjs';
import {createStrictIamHandler} from './strict_runtime.mjs';
import {AndroidBuildPolicy,androidAttestationMethod} from './android_build_policy.mjs';
import {createRenewableHttpHandler} from './renewable_http.mjs';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {RenewableAdmin} from './renewable_admin.mjs';
import {sign as legacySign,verify as legacyVerify} from '../../core/security.mjs';
import {digest} from '../../core/contracts.mjs';
import {StepUpRepository,stepUpProofBytes} from './stepup_repository.mjs';
import {AuthRateGate} from './auth_rate_gate.mjs';
import {quarantineRestoredIam} from './restore_quarantine.mjs';
import {ResumeRepository} from './resume_repository.mjs';
import {assertBoundSession} from './bound_session.mjs';
import {enrollmentProofBytes} from './enrollment_crypto.mjs';
import {opaqueProof,parseInstallationKey,resumeTranscript} from './resume_crypto.mjs';
async function fixture(t){
 const db=new PGlite(); t.after(()=>db.close());
 for(const file of ['../../sql/001_staging.sql','../../sql/003_installation_authority.sql','./009_iam_trust_preview.sql','./010_iam_cutover_preview.sql','./012_iam_auth_ephemeral_preview.sql'])
  await db.exec(await readFile(new URL(file,import.meta.url),'utf8'));
 // Synthetic controlled bootstrap; not a production opening path.
 await db.exec("UPDATE p22_stage26.iam_security_state SET recovery_status='READY' WHERE scope='global'");
 const repository={async transaction(fn){await db.exec('BEGIN ISOLATION LEVEL SERIALIZABLE');try{const r=await fn(db);await db.exec('COMMIT');return r;}catch(e){await db.exec('ROLLBACK');throw e;}}};
 const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
 const spki=publicKey.export({format:'der',type:'spki'}).toString('base64url');
 const fingerprint=parseInstallationKey(spki).fingerprint;
 const audience='synthetic.apps.googleusercontent.com';
 let subject='a',wrongNonce=false,wrongAttestation=false,policy=true,now=100;
 const service=new EnrollmentRepository(repository,{environment:'test',audience:'p22',googleAudience:audience,allowNew:true,clock:()=>now,
  admitAttempt:async()=>true,
  verifyGoogle:async({expectedNonce})=>({iss:'https://accounts.google.com',aud:audience,sub:subject,nonce:wrongNonce?'bad':expectedNonce,emailVerified:true,iat:100,exp:700}),
  verifyAttestation:async({expectedNonce,expectedProduct})=>({challenge:expectedNonce,product:wrongAttestation?'CLIENT':expectedProduct,keyFingerprint:fingerprint,
   packageName:'synthetic.master',signerSha256:'a'.repeat(64),method:'synthetic',policyRevision:1}),
  assertCurrentBuildPolicy:async()=>policy});
 const proof=(ch,secret=opaqueProof())=>{
  const input={idToken:'test.jwt.token',spki,secret};
  return {challengeId:ch.challengeId,...input,signature:sign('sha256',enrollmentProofBytes(ch,input),privateKey).toString('base64url')};
 };
 const claims=s=>({sid:s.sid,sub:s.uid,iid:s.iid,rv:s.roleVersion});
 return {db,service,repository,proof,claims,privateKey,setSubject:v=>subject=v,setWrongNonce:v=>wrongNonce=v,
  setWrongAttestation:v=>wrongAttestation=v,setPolicy:v=>policy=v,setClock:v=>now=v};
}
test('register, lost-response resume and explicit account switch with same installation key',async t=>{
 const f=await fixture(t);const ch=await f.service.issue({purpose:'REGISTER',iid:'i',product:'MASTER'});
 const input=f.proof(ch);const first=await f.service.complete(input);
 assert.equal(first.familyId,ch.challengeId);assert.equal(first.session.iid,'i');
 await assertBoundSession(f.db,f.claims(first.session),101);
 await assert.rejects(f.service.complete(input));
 const resume=new ResumeRepository(f.repository,{environment:'test',audience:'p22',clock:()=>101});
 const rc=await resume.issue({familyId:ch.challengeId,secret:input.secret});
 const resumed=await resume.consume({familyId:ch.challengeId,secret:input.secret,challengeId:rc.challengeId,
  signature:sign('sha256',resumeTranscript(rc),f.privateKey).toString('base64url')});
 assert.equal(resumed.uid,first.session.uid);
 f.setSubject('b');
 const link=await f.service.issue({purpose:'LINK',iid:'i',product:'MASTER'});
 const second=await f.service.complete(f.proof(link));
 assert.notEqual(first.session.uid,second.session.uid);
 await assert.rejects(assertBoundSession(f.db,f.claims(first.session),101),{code:'SESSION_REVOKED'});
 await assert.rejects(assertBoundSession(f.db,f.claims(resumed),101),{code:'SESSION_REVOKED'});
 await assertBoundSession(f.db,f.claims(second.session),101);
 const {rows}=await f.db.query("SELECT revision FROM p22_stage26.iam_security_state WHERE scope='global'");
 assert.equal(Number(rows[0].revision),2);
});
test('nonce, attestation, current build policy and administrative block are fail-closed',async t=>{
 const f=await fixture(t);const ch=await f.service.issue({purpose:'REGISTER',iid:'i',product:'MASTER'});
 const input=f.proof(ch);f.setWrongNonce(true);await assert.rejects(f.service.complete(input));f.setWrongNonce(false);
 f.setWrongAttestation(true);await assert.rejects(f.service.complete(input));f.setWrongAttestation(false);
 f.setPolicy(false);await assert.rejects(f.service.complete(input));f.setPolicy(true);
 const first=await f.service.complete(input);
 await f.db.query("UPDATE p22_stage26.iam_trust_links SET status='BLOCKED',revision=revision+1,revoked_at=CURRENT_TIMESTAMP WHERE uid=$1 AND iid='i'",[first.session.uid]);
 const link=await f.service.issue({purpose:'LINK',iid:'i',product:'MASTER'});
 await assert.rejects(f.service.complete(f.proof(link)));
 await assert.rejects(assertBoundSession(f.db,f.claims(first.session),101));
 await assert.rejects(f.service.issue({purpose:'LINK',iid:'i',product:'CLIENT'}));
 await assert.rejects(f.service.issue({purpose:'REGISTER',iid:'i',product:'MASTER'}));
});

test('logout revokes old access, rejects pre-logout enrollment challenge, permits explicit fresh Google link',async t=>{
 const f=await fixture(t);const first=await f.service.complete(f.proof(await f.service.issue({purpose:'REGISTER',iid:'i',product:'MASTER'})));
 const stale=await f.service.issue({purpose:'LINK',iid:'i',product:'MASTER'});
 const ctl=new TrustControl(f.repository,{ownerSubjects:['owner'],assertStepUp:async()=>false,clock:()=>101});
 assert.equal((await ctl.mutate(f.claims(first.session),{scope:'LINK',action:'LOGOUT',uid:first.session.uid,iid:'i',expectedVersion:'1'})).state,'REVOKED');
 await assert.rejects(assertBoundSession(f.db,f.claims(first.session),101));
 await assert.rejects(f.service.complete(f.proof(stale)));
 const next=await f.service.complete(f.proof(await f.service.issue({purpose:'LINK',iid:'i',product:'MASTER'})));
 assert.equal(next.session.uid,first.session.uid);
 await assertBoundSession(f.db,f.claims(next.session),101);
});
test('OWNER can block user and link; no stale grants after unblock; CLIENT and missing step-up denied',async t=>{
 const f=await fixture(t);
 f.setSubject('owner');const owner=await f.service.complete(f.proof(await f.service.issue({purpose:'REGISTER',iid:'owner_i',product:'MASTER'})));
 // Separate installation uses a second real key; verifier fixture derives key from expected SPKI.
 const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
 const spki=publicKey.export({format:'der',type:'spki'}).toString('base64url');
 const fingerprint=parseInstallationKey(spki).fingerprint;
 f.service.verifyAttestation=async({expectedNonce,expectedProduct})=>({challenge:expectedNonce,product:expectedProduct,keyFingerprint:fingerprint,
 packageName:'synthetic.client',signerSha256:'b'.repeat(64),method:'synthetic',policyRevision:1});
 f.setSubject('b');
 const proof=ch=>{const input={idToken:'test.jwt.token',spki,secret:opaqueProof()};return {...input,challengeId:ch.challengeId,signature:sign('sha256',enrollmentProofBytes(ch,input),privateKey).toString('base64url')};};
 const target=await f.service.complete(proof(await f.service.issue({purpose:'REGISTER',iid:'target_i',product:'CLIENT'})));
 const stale=await f.service.issue({purpose:'LINK',iid:'target_i',product:'CLIENT'});
 let stepUp=false;
 const ctl=new TrustControl(f.repository,{ownerSubjects:['owner'],assertStepUp:async()=>stepUp,clock:()=>101});
 const ownerClaims=f.claims(owner.session),targetClaims=f.claims(target.session);
 const q={scope:'USER',action:'BLOCK',uid:target.session.uid,expectedVersion:'1'};
 await assert.rejects(ctl.mutate(ownerClaims,q),{code:'IAM_STEP_UP_REQUIRED'});
 stepUp=true;
 await assert.rejects(ctl.mutate(targetClaims,{...q,uid:owner.session.uid}),{code:'IAM_SECURITY_DENIED'});
 const result=await ctl.mutate(ownerClaims,q);
 assert.equal(result.securityRevision,'3');
 await assert.rejects(assertBoundSession(f.db,targetClaims,101));
 await assert.rejects(f.service.complete(proof(stale)));
 await ctl.mutate(ownerClaims,{...q,action:'UNBLOCK',expectedVersion:'2'});
 await assert.rejects(assertBoundSession(f.db,targetClaims,101));
 await assert.rejects(f.service.complete(proof(stale)));
 const renewed=await f.service.complete(proof(await f.service.issue({purpose:'LINK',iid:'target_i',product:'CLIENT'})));
 const link={scope:'LINK',action:'BLOCK',uid:target.session.uid,iid:'target_i',expectedVersion:'2'};
 await ctl.mutate(ownerClaims,link);
 await assert.rejects(f.service.complete(proof(await f.service.issue({purpose:'LINK',iid:'target_i',product:'CLIENT'}))));
 await ctl.mutate(ownerClaims,{...link,action:'UNBLOCK',expectedVersion:'3'});
 await assert.rejects(assertBoundSession(f.db,f.claims(renewed.session),101));
 const fresh=await f.service.complete(proof(await f.service.issue({purpose:'LINK',iid:'target_i',product:'CLIENT'})));
 await ctl.mutate(ownerClaims,{scope:'INSTALLATION',action:'BLOCK',iid:'target_i',expectedVersion:'1'});
 await assert.rejects(assertBoundSession(f.db,f.claims(fresh.session),101));
 await assert.rejects(f.service.issue({purpose:'LINK',iid:'target_i',product:'CLIENT'}));
 await ctl.mutate(ownerClaims,{scope:'INSTALLATION',action:'UNBLOCK',iid:'target_i',expectedVersion:'2'});
 await assert.rejects(assertBoundSession(f.db,f.claims(fresh.session),101));
});

test('step-up proof is bound to the exact action and consumed in the successful mutation only',async t=>{
 const f=await fixture(t);f.setSubject('owner');
 const owner=await f.service.complete(f.proof(await f.service.issue({purpose:'REGISTER',iid:'i',product:'MASTER'})));
 await f.db.exec("INSERT INTO p22_stage26.identities VALUES ('target','https://accounts.google.com','target'); INSERT INTO p22_stage26.authority(uid) VALUES ('target')");
 const claims=f.claims(owner.session);
 const q={scope:'USER',action:'BLOCK',uid:'target',expectedVersion:'1'};
 const audience='synthetic.apps.googleusercontent.com';
 const step=new StepUpRepository(f.repository,{environment:'test',audience:'p22',googleAudience:audience,clock:()=>101,
  admitAttempt:async()=>true,verifyGoogle:async({expectedNonce})=>({iss:'https://accounts.google.com',aud:audience,sub:'owner',
   nonce:expectedNonce,emailVerified:true,iat:100,exp:700})});
 const ch=await step.issue(claims,q),idToken='test.jwt.token';
 const signature=sign('sha256',stepUpProofBytes(ch,idToken),f.privateKey).toString('base64url');
 const proof={challengeId:ch.challengeId,idToken,signature};
 await assert.rejects(step.prepare(claims,{...q,action:'UNBLOCK'},proof),{code:'IAM_STEP_UP_REQUIRED'});
 const consume=await step.prepare(claims,q,proof);
 await assert.rejects(f.repository.transaction(async c=>{await consume(c,claims,q);throw Error('rollback');}),/rollback/);
 const ctl=new TrustControl(f.repository,{ownerSubjects:['owner'],assertStepUp:consume,clock:()=>101});
 assert.equal((await ctl.mutate(claims,q)).changed,true);
 await assert.rejects(f.repository.transaction(c=>consume(c,claims,q)),{code:'IAM_STEP_UP_REQUIRED'});
});
test('auth rate windows persist rejected attempts, bound peer allocation and reset on next window',async t=>{
 const f=await fixture(t);let now=100;
 const gate=new AuthRateGate(f.repository,{key:Buffer.alloc(32,7),clock:()=>now,
  policies:{ENROLL_ISSUE:{windowSec:60,perPeer:2,global:4}}});
 assert.equal(await gate.admit('ENROLL_ISSUE','peer-a'),true);
 assert.equal(await gate.admit('ENROLL_ISSUE','peer-a'),true);
 assert.equal(await gate.admit('ENROLL_ISSUE','peer-a'),false);
 assert.equal(await gate.admit('ENROLL_ISSUE','peer-b'),true);
 assert.equal(await gate.admit('ENROLL_ISSUE','peer-c'),false);
 const rows=(await f.db.query('SELECT bucket_hash,attempts FROM p22_stage26.iam_rate_windows')).rows;
 assert.equal(rows.length,3);assert.ok(rows.every(r=>/^[a-f0-9]{64}$/.test(r.bucket_hash)));
 now=120;assert.equal(await gate.admit('ENROLL_ISSUE','peer-a'),true);
});

test('restored IAM gate refuses fresh enrollment and old credential reuse; quarantine is repeatable',async t=>{
 const f=await fixture(t);const first=await f.service.complete(f.proof(await f.service.issue({purpose:'REGISTER',iid:'i',product:'MASTER'})));
 const oldClaims=f.claims(first.session);
 const stale=await f.service.issue({purpose:'LINK',iid:'i',product:'MASTER'});
 const q=await f.repository.transaction(c=>quarantineRestoredIam(c));
 assert.deepEqual(q,{recoveryStatus:'QUARANTINED',archivedRevision:'1'});
 assert.deepEqual(await f.repository.transaction(c=>quarantineRestoredIam(c)),q);
 await assert.rejects(assertBoundSession(f.db,oldClaims,101));
 await assert.rejects(f.service.issue({purpose:'REGISTER',iid:'new',product:'CLIENT'}),{code:'IAM_RECOVERY_CLOSED'});
 await assert.rejects(f.service.complete(f.proof(stale)));
 const state=(await f.db.query("SELECT recovery_status,revision FROM p22_stage26.iam_security_state WHERE scope='global'")).rows[0];
 assert.equal(state.recovery_status,'QUARANTINED');assert.equal(Number(state.revision),1);
 const counts=(await f.db.query("SELECT (SELECT count(*) FROM p22_stage26.iam_session_families WHERE revoked_at IS NULL) active_families,(SELECT count(*) FROM p22_stage26.iam_access_bindings) bindings,(SELECT count(*) FROM p22_stage26.iam_enrollment_challenges) challenges")).rows[0];
 assert.ok(Object.values(counts).every(v=>Number(v)===0));
 // Test-only state flip: even that cannot revive the old sessions.
 await f.db.exec("UPDATE p22_stage26.iam_security_state SET recovery_status='READY'");
 await assert.rejects(assertBoundSession(f.db,oldClaims,101));
});

test('isolated gateway signs only committed bound sessions, rejects legacy and wrong environment tokens, reuses catalog verification',async t=>{
 const f=await fixture(t);f.setSubject('owner');
 const key=Buffer.alloc(32,8),legacyKey=Buffer.alloc(32,9);
 let now=101;
 const codec=new RenewableTokenCodec({key,legacyKey,environment:'test',clock:()=>now});
 const resume=new ResumeRepository(f.repository,{environment:'test',audience:'p22',clock:()=>now});
 const catalog=new RenewableCatalogRepository(f.repository,{ownerSubjects:['owner'],clock:()=>now});
 let allow=true;
 const gateway=new RenewableGateway({enrollment:f.service,resume,codec,catalog,rateGate:{admit:async()=>allow}});
 const call=(path,body,bearer)=>gateway.handle({method:'POST',path,body,bearer,trustedPeer:'synthetic'});
 const ch=await call('/_iam/r1/enroll/challenge',{purpose:'REGISTER',iid:'i',product:'MASTER'});
 const input=f.proof(ch);
 const result=await call('/_iam/r1/enroll/complete',input);
 assert.equal(result.familyId,ch.challengeId);
 assert.equal(result.product,'MASTER');
 assert.equal(result.secret,undefined);
 const claims=codec.verify(result.token);
 assert.equal(claims.sub,result.uid);
 assert.equal((await f.repository.transaction(c=>catalog.actor(c,claims))).role,'OWNER');
 const snapshot={scope:'client:public',catalogRevision:1,items:[]};
 const snapshotHash=digest(snapshot),snapshotId='sha256-'+snapshotHash;
 const head={scope:'client:public',catalogRevision:1,snapshotHash,snapshotId};
 await f.db.query("INSERT INTO p22_stage26.snapshots VALUES($1,'client:public',$2,$3)",[snapshotId,snapshotHash,snapshot]);
 await f.db.query("INSERT INTO p22_stage26.heads VALUES('client:public',1,$1,$2)",[snapshotHash,head]);
 assert.deepEqual((await call('/_iam/r1/catalog/head',{scope:'client:public'},result.token)).head,head);
 assert.deepEqual((await call('/_iam/r1/catalog/snapshot',{scope:'client:public',snapshotId},result.token)).snapshot,snapshot);
 const old=legacySign({...claims,iss:'urn:alchemist:staging27',aud:'protocol22-staging',kind:'session'},legacyKey);
 assert.throws(()=>codec.verify(old),{code:'AUTH_REQUIRED'});
 assert.throws(()=>legacyVerify(result.token,legacyKey,{issuer:'urn:alchemist:staging27',audience:'protocol22-staging',kind:'session',clock:()=>now}),{code:'AUTH_REQUIRED'});
 const other=new RenewableTokenCodec({key,legacyKey,environment:'prod',clock:()=>now});
 assert.throws(()=>other.verify(result.token),{code:'AUTH_REQUIRED'});
 assert.throws(()=>new RenewableTokenCodec({key,legacyKey:key,environment:'test'}),/IAM_DISTINCT_TOKEN_KEY_REQUIRED/);
 await assert.rejects(call('/_staging/session/google',{},result.token),{code:'NOT_FOUND'});
 await assert.rejects(call('/_iam/r1/catalog/head',{scope:'client:public',uid:'forged'},result.token),{code:'IAM_REQUEST_INVALID'});
 allow=false;
 await assert.rejects(call('/_iam/r1/resume/challenge',{familyId:result.familyId,secret:input.secret}),{code:'IAM_RATE_LIMITED'});
 allow=true;now=401;
 await assert.rejects(call('/_iam/r1/catalog/head',{scope:'client:public'},result.token),{code:'AUTH_REQUIRED'});
 const r=await call('/_iam/r1/resume/challenge',{familyId:result.familyId,secret:input.secret});
 const renewed=await call('/_iam/r1/resume/complete',{familyId:result.familyId,secret:input.secret,challengeId:r.challengeId,
  signature:sign('sha256',resumeTranscript(r),f.privateKey).toString('base64url')});
 assert.equal(renewed.uid,result.uid);
 await call('/_iam/r1/catalog/head',{scope:'client:public'},renewed.token);
 await f.db.exec("UPDATE p22_stage26.iam_user_security SET blocked=true");
 await assert.rejects(call('/_iam/r1/catalog/head',{scope:'client:public'},renewed.token),{code:'SESSION_REVOKED'});
});

test('signed admin gateway reuses role mutation receipts and updates security highwater only once',async t=>{
 const f=await fixture(t);
 await f.db.exec(await readFile(new URL('../../sql/008_admin_v1.sql',import.meta.url),'utf8'));
 f.setSubject('owner');
 const owner=await f.service.complete(f.proof(await f.service.issue({purpose:'REGISTER',iid:'i',product:'MASTER'})));
 await f.db.exec("INSERT INTO p22_stage26.identities VALUES ('target','https://accounts.google.com','target'); INSERT INTO p22_stage26.authority(uid) VALUES ('target')");
 const key=Buffer.alloc(32,8),legacyKey=Buffer.alloc(32,9),clock=()=>101;
 const codec=new RenewableTokenCodec({key,legacyKey,environment:'test',clock});
 const catalog=new RenewableCatalogRepository(f.repository,{ownerSubjects:['owner'],clock});
 const googleAudience='synthetic.apps.googleusercontent.com';
 const stepUp=new StepUpRepository(f.repository,{environment:'test',audience:'p22',googleAudience,clock,
  admitAttempt:async()=>true,verifyGoogle:async({expectedNonce})=>({iss:'https://accounts.google.com',aud:googleAudience,sub:'owner',
   nonce:expectedNonce,emailVerified:true,iat:100,exp:700})});
 const admin=new RenewableAdmin(f.repository,{catalog,stepUp,ownerSubjects:['owner'],googleAudience,clock});
 const gateway=new RenewableGateway({enrollment:f.service,resume:{},codec,catalog,admin,rateGate:{admit:async()=>true}});
 const token=codec.issue(owner.session);
 const call=(path,body,bearer=token)=>gateway.handle({method:'POST',path,body,bearer,trustedPeer:'test'});
 const lookup=await call('/_iam/r1/admin/lookup',{by:'installationId',value:'i'});
 assert.equal(lookup.accounts[0].role,'OWNER');
 assert.equal(lookup.accounts[0].installations[0].trustRevision,'1');
 const request={requestId:'role1',accountId:'target',expectedRoleVersion:1,role:'EDITOR',canManageSubordinateRoles:false};
 const action={operation:'ROLE_SET',request};
 async function prepared(a){
  const ch=await call('/_iam/r1/admin/stepup',a),idToken='test.jwt.token';
  return {challengeId:ch.challengeId,idToken,signature:sign('sha256',stepUpProofBytes(ch,idToken),f.privateKey).toString('base64url')};
 }
 const proof=await prepared(action);
 await assert.rejects(call('/_iam/r1/admin/mutate',{...action,request:{...request,role:'ADMIN'},proof}));
 const result=await call('/_iam/r1/admin/mutate',{...action,proof});
 assert.equal(result.account.role,'EDITOR');
 assert.equal(result.account.roleVersion,2);
 await assert.rejects(call('/_iam/r1/admin/mutate',{...action,proof}));
 const retry=await call('/_iam/r1/admin/mutate',{...action,proof:await prepared(action)});
 assert.deepEqual(retry,result);
 const state=(await f.db.query("SELECT revision FROM p22_stage26.iam_security_state")).rows[0];
 assert.equal(Number(state.revision),2);
 const trust={operation:'TRUST_SET',request:{scope:'USER',action:'BLOCK',uid:'target',expectedVersion:'1'}};
 assert.equal((await call('/_iam/r1/admin/mutate',{...trust,proof:await prepared(trust)})).state,'BLOCKED');
 const account=(await call('/_iam/r1/admin/lookup',{by:'accountId',value:'target'})).accounts[0];
 assert.equal(account.blocked,true);
 assert.equal(account.generation,'2');
 assert.equal(account.role,'EDITOR');
 assert.equal(account.subject,undefined);
});

test('isolated HTTP server authenticates and rate limits real JSON requests with no legacy fallback',async t=>{
 const f=await fixture(t);f.setSubject('owner');
 const clock=()=>101,key=Buffer.alloc(32,8),legacyKey=Buffer.alloc(32,9);
 const codec=new RenewableTokenCodec({key,legacyKey,environment:'test',clock});
 const resume=new ResumeRepository(f.repository,{environment:'test',audience:'p22',clock});
 const catalog=new RenewableCatalogRepository(f.repository,{ownerSubjects:['owner'],clock});
 const rateGate=new AuthRateGate(f.repository,{key:Buffer.alloc(32,7),clock,
  policies:Object.fromEntries(['ENROLL_ISSUE','ENROLL_COMPLETE','RESUME_ISSUE','RESUME_COMPLETE'].map(a=>[a,{windowSec:60,perPeer:2,global:8}]))});
 const gateway=new RenewableGateway({enrollment:f.service,resume,codec,catalog,rateGate});
 const server=createServer({requestTimeout:10000},createRenewableHttpHandler({gateway,enabled:true,
  peerFromRequest:req=>req.socket.remoteAddress}));
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
 const url='http://127.0.0.1:'+server.address().port;
 const call=async(path,body,{token,method='POST',headers={}}={})=>{
  const r=await fetch(url+path,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{}),...headers},
   ...(method==='POST'?{body:typeof body==='string'?body:JSON.stringify(body)}:{})});
  assert.equal(r.headers.get('cache-control'),'no-store');
  return {status:r.status,body:await r.json()};
 };
 assert.equal((await call('/_staging/session/google',{})).status,404);
 assert.equal((await call('/_iam/r1/admin/lookup',{})).status,404);
 assert.equal((await call('/_iam/r1/enroll/challenge',{}, {method:'GET'})).status,405);
 assert.equal((await call('/_iam/r1/enroll/challenge','not json')).status,422);
 assert.equal((await call('/_iam/r1/enroll/challenge',{}, {headers:{'Content-Type':'text/plain'}})).status,415);
 const ch=await call('/_iam/r1/enroll/challenge',{purpose:'REGISTER',iid:'i',product:'MASTER'});
 assert.equal(ch.status,200);
 const registered=await call('/_iam/r1/enroll/complete',f.proof(ch.body));
 assert.equal(registered.status,200);
 const token=registered.body.token;
 assert.equal(codec.verify(token).product,'MASTER');
 assert.equal(registered.body.secret,undefined);
 assert.equal((await call('/_iam/r1/catalog/head',{scope:'client:public'})).status,401);
 const snapshot={scope:'client:public',catalogRevision:1,items:[]};
 const snapshotHash=digest(snapshot),snapshotId='sha256-'+snapshotHash,head={scope:'client:public',catalogRevision:1,snapshotHash,snapshotId};
 await f.db.query("INSERT INTO p22_stage26.snapshots VALUES($1,'client:public',$2,$3)",[snapshotId,snapshotHash,snapshot]);
 await f.db.query("INSERT INTO p22_stage26.heads VALUES('client:public',1,$1,$2)",[snapshotHash,head]);
 assert.deepEqual((await call('/_iam/r1/catalog/head',{scope:'client:public'},{token})).body.head,head);
 const second=await call('/_iam/r1/enroll/challenge',{purpose:'REGISTER',iid:'other',product:'CLIENT'},{headers:{'X-Forwarded-For':'1.2.3.4'}});
 assert.equal(second.status,200);
 const blocked=await call('/_iam/r1/enroll/challenge',{purpose:'REGISTER',iid:'third',product:'CLIENT'},{headers:{'X-Forwarded-For':'4.3.2.1'}});
 assert.equal(blocked.status,429);
 assert.equal(blocked.body.error,'IAM_RATE_LIMITED');
});

test('current protected signer withdrawal denies enrolled sessions, renewal and new account links without altering R1',async t=>{
 const f=await fixture(t);f.setSubject('owner');
 const rule={product:'MASTER',packageName:'synthetic.master',signerSha256:'a'.repeat(64),minVersionCode:'1'};
 let policy=new AndroidBuildPolicy({revision:1,builds:[rule]});
 const current=(c,e)=>policy.assertCurrent(c,e);
 f.service.assertCurrentBuildPolicy=current;
 const originalVerifier=f.service.verifyAttestation;
 f.service.verifyAttestation=async q=>({...await originalVerifier(q),method:androidAttestationMethod});
 const ch=await f.service.issue({purpose:'REGISTER',iid:'i',product:'MASTER'}),input=f.proof(ch);
 const registered=await f.service.complete(input);
 const claims=f.claims(registered.session);
 const now=101,clock=()=>now;
 const resume=new ResumeRepository(f.repository,{environment:'test',audience:'p22',clock,assertCurrentBuildPolicy:current});
 const catalog=new RenewableCatalogRepository(f.repository,{ownerSubjects:['owner'],clock,assertCurrentBuildPolicy:current});
 assert.equal((await f.repository.transaction(c=>catalog.actor(c,{...claims,product:'MASTER'}))).role,'OWNER');
 const challenge=await resume.issue({familyId:registered.familyId,secret:input.secret});
 const link=await f.service.issue({purpose:'LINK',iid:'i',product:'MASTER'});
 policy=new AndroidBuildPolicy({revision:2,builds:[{...rule,signerSha256:'b'.repeat(64)}]});
 await assert.rejects(f.repository.transaction(c=>catalog.actor(c,{...claims,product:'MASTER'})),{code:'SESSION_REVOKED'});
 await assert.rejects(resume.issue({familyId:registered.familyId,secret:input.secret}),{code:'IAM_RESUME_DENIED'});
 await assert.rejects(resume.consume({familyId:registered.familyId,secret:input.secret,challengeId:challenge.challengeId,
  signature:sign('sha256',resumeTranscript(challenge),f.privateKey).toString('base64url')}),{code:'IAM_RESUME_DENIED'});
 await assert.rejects(f.service.complete(f.proof(link)));
});

test('strict isolated composition charges admission exactly once, does not expose disabled routes',async t=>{
 const f=await fixture(t);
 const config={repository:f.repository,environment:'test',audience:'p22',googleAudience:'synthetic.apps.googleusercontent.com',
  ownerSubjects:['owner'],buildPolicy:{revision:1,builds:[{product:'MASTER',packageName:'synthetic.master',signerSha256:'a'.repeat(64),minVersionCode:'1'}]},
  sessionKey:Buffer.alloc(32,8),legacySessionKey:Buffer.alloc(32,9),rateKey:Buffer.alloc(32,7),
  ratePolicies:Object.fromEntries(['ENROLL_ISSUE','ENROLL_COMPLETE','RESUME_ISSUE','RESUME_COMPLETE'].map(a=>[a,{windowSec:60,perPeer:1,global:2}])),
  javaPath:'/synthetic/java',classpath:'/synthetic/lib/*',peerFromRequest:r=>r.socket.remoteAddress,clock:()=>101};
 assert.throws(()=>createStrictIamHandler({...config,rateKey:config.sessionKey}),/IAM_RUNTIME_CONFIG_REQUIRED/);
 assert.throws(()=>createStrictIamHandler({...config,ratePolicies:{}}),/IAM_RATE_POLICY_REQUIRED/);
 const enabled=createStrictIamHandler({...config,enabled:true});
 const disabled=createStrictIamHandler(config);
 async function listen(handler){
  const server=createServer(handler);server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
  return 'http://127.0.0.1:'+server.address().port;
 }
 const url=await listen(enabled),off=await listen(disabled);
 const body={purpose:'REGISTER',iid:'i',product:'MASTER'};
 const call=(base,path,q)=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(q)});
 assert.equal((await call(off,'/_iam/r1/enroll/challenge',body)).status,404);
 assert.equal((await call(url,'/_iam/r1/enroll/challenge',body)).status,200);
 assert.equal((await call(url,'/_iam/r1/enroll/challenge',body)).status,429);
 assert.equal((await call(url,'/_iam/r1/admin/lookup',{})).status,404);
 assert.equal((await call(url,'/_staging/session/google',{})).status,404);
 const count=(await f.db.query('SELECT count(*) n FROM p22_stage26.iam_enrollment_challenges')).rows[0];
 assert.equal(Number(count.n),1);
});
test('signed self logout derives canonical account/link without user-supplied version or Google',async t=>{
 const f=await fixture(t);
 const first=await f.service.complete(f.proof(await f.service.issue({purpose:'REGISTER',iid:'i',product:'MASTER'})));
 const ctl=new TrustControl(f.repository,{ownerSubjects:['owner'],assertStepUp:async()=>false,clock:()=>101});
 const codec=new RenewableTokenCodec({key:Buffer.alloc(32,8),legacyKey:Buffer.alloc(32,9),environment:'test',clock:()=>101});
 const catalog=new RenewableCatalogRepository(f.repository,{ownerSubjects:['owner'],clock:()=>101});
 const gateway=new RenewableGateway({enrollment:f.service,resume:{},codec,catalog,rateGate:{admit:async()=>true},trustLogout:c=>ctl.logout(c)});
 const token=codec.issue(first.session);
 const call=body=>gateway.handle({method:'POST',path:'/_iam/r1/session/logout',body,bearer:token,trustedPeer:'test'});
 await assert.rejects(call({uid:'another'}),{code:'IAM_REQUEST_INVALID'});
 assert.deepEqual(await call({}),{changed:true,state:'REVOKED',securityRevision:'2',version:'2'});
 await assert.rejects(call({}),{code:'SESSION_REVOKED'});
 await assert.rejects(assertBoundSession(f.db,f.claims(first.session),101));
});
