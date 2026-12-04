import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {EnrollmentRepository} from './enrollment_repository.mjs';
import {ResumeRepository} from './resume_repository.mjs';
import {assertBoundSession} from './bound_session.mjs';
import {enrollmentProofBytes} from './enrollment_crypto.mjs';
import {opaqueProof,parseInstallationKey,resumeTranscript} from './resume_crypto.mjs';
async function fixture(t){
 const db=new PGlite(); t.after(()=>db.close());
 for(const file of ['../../sql/001_staging.sql','../../sql/003_installation_authority.sql','./009_iam_trust_preview.sql','./010_iam_cutover_preview.sql'])
  await db.exec(await readFile(new URL(file,import.meta.url),'utf8'));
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
