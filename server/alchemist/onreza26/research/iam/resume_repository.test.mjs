import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {ResumeRepository} from './resume_repository.mjs';
import {assertBoundSession} from './bound_session.mjs';
import {opaqueProof,resumeDigest,resumeTranscript,parseInstallationKey} from './resume_crypto.mjs';

async function fixture(t) {
 const db=new PGlite(); t.after(()=>db.close());
 for(const path of ['../../sql/001_staging.sql','../../sql/003_installation_authority.sql','./009_iam_trust_preview.sql','./010_iam_cutover_preview.sql'])
  await db.exec(await readFile(new URL(path,import.meta.url),'utf8'));
 await db.exec("UPDATE p22_stage26.iam_security_state SET recovery_status='READY' WHERE scope='global'");
 const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
 const der=publicKey.export({format:'der',type:'spki'});
 const fp=parseInstallationKey(der.toString('base64url')).fingerprint;
 const secret=opaqueProof();
 await db.exec("INSERT INTO p22_stage26.identities VALUES ('u','synthetic','u'); INSERT INTO p22_stage26.authority(uid) VALUES ('u'); INSERT INTO p22_stage26.installations(iid) VALUES ('i'); INSERT INTO p22_stage26.installation_security VALUES ('i',false,1); INSERT INTO p22_stage26.iam_user_security(uid) VALUES ('u')");
 await db.query("INSERT INTO p22_stage26.iam_installation_identity(iid,product,device_mode,key_id,public_key_spki,key_fingerprint,verification_method,verification_policy_revision,package_name,signer_sha256,verified_at) VALUES ('i','MASTER','PERSONAL','k',$1,$2,'synthetic',1,'synthetic.package',$2,CURRENT_TIMESTAMP)",[new Uint8Array(der),fp]);
 await db.exec("INSERT INTO p22_stage26.iam_trust_links(uid,iid,product,device_mode,status,confirmed_at) VALUES ('u','i','MASTER','PERSONAL','ACTIVE',CURRENT_TIMESTAMP)");
 await db.query("INSERT INTO p22_stage26.iam_session_families(family_id,uid,iid,trust_revision,installation_generation,user_generation,key_version,resume_digest) VALUES ('f','u','i',1,1,1,1,$1)",[resumeDigest(secret)]);
 const repository={async transaction(fn){await db.exec('BEGIN ISOLATION LEVEL SERIALIZABLE');try{const r=await fn(db);await db.exec('COMMIT');return r;}catch(e){await db.exec('ROLLBACK');throw e;}}};
 let now=100;
 const service=new ResumeRepository(repository,{environment:'test',audience:'p22',clock:()=>now});
 const input={familyId:'f',secret};
 const proof=ch=>({...input,challengeId:ch.challengeId,signature:sign('sha256',resumeTranscript(ch),privateKey).toString('base64url')});
 return {db,service,input,proof,clock:n=>now=n};
}
test('challenge issuance is idempotent while pending, consume is one-use and new challenge is allowed',async t=>{
 const f=await fixture(t);const ch=await f.service.issue(f.input);
 assert.deepEqual(await f.service.issue(f.input),ch);
 const session=await f.service.consume(f.proof(ch));
 assert.equal(session.uid,'u');assert.equal(session.iid,'i');assert.equal(session.expiresAt,400);
 const claims={sid:session.sid,sub:session.uid,iid:session.iid,rv:session.roleVersion};
 assert.deepEqual(await assertBoundSession(f.db,claims,101),{product:'MASTER'});
 await assert.rejects(assertBoundSession(f.db,{...claims,sub:'other'},101),{code:'SESSION_REVOKED'});
 await assert.rejects(assertBoundSession(f.db,claims,400),{code:'SESSION_REVOKED'});
 await assert.rejects(f.service.consume(f.proof(ch)),{code:'IAM_RESUME_DENIED'});
 const next=await f.service.issue(f.input);assert.notEqual(next.challengeId,ch.challengeId);
 await assert.rejects(f.service.consume(f.proof(ch)),{code:'IAM_RESUME_DENIED'});
 const nextSession=await f.service.consume(f.proof(next));
 assert.notEqual(nextSession.sid,session.sid);
 await f.db.exec("UPDATE p22_stage26.iam_session_families SET revoked_at=CURRENT_TIMESTAMP WHERE family_id='f'");
 await assert.rejects(assertBoundSession(f.db,claims,101),{code:'SESSION_REVOKED'});
 const rows=(await f.db.query('SELECT count(*) n FROM p22_stage26.iam_resume_challenges')).rows;
 assert.equal(Number(rows[0].n),1);
});
test('wrong secret, expired challenge, revocation after challenge issuance and generation mismatch fail closed',async t=>{
 const f=await fixture(t);await assert.rejects(f.service.issue({...f.input,secret:opaqueProof()}));
 const ch=await f.service.issue(f.input);f.clock(220);
 await assert.rejects(f.service.consume(f.proof(ch)));
 const next=await f.service.issue(f.input);
 await f.db.exec("UPDATE p22_stage26.installation_security SET blocked=true,generation=2 WHERE iid='i'");
 await assert.rejects(f.service.consume(f.proof(next)),{code:'IAM_RESUME_DENIED'});
 await f.db.exec("UPDATE p22_stage26.installation_security SET blocked=false WHERE iid='i'");
 await assert.rejects(f.service.issue(f.input),{code:'IAM_RESUME_DENIED'});
});
test('calendar inactivity alone does not expire trusted family; user/link revocations do',async t=>{
 const f=await fixture(t);f.clock(100+365*86400);
 const ch=await f.service.issue(f.input);
 await f.db.exec("UPDATE p22_stage26.iam_trust_links SET status='REVOKED',revision=2,revoked_at=CURRENT_TIMESTAMP WHERE uid='u' AND iid='i'");
 await assert.rejects(f.service.consume(f.proof(ch)),{code:'IAM_RESUME_DENIED'});
 await assert.rejects(f.service.issue(f.input),{code:'IAM_RESUME_DENIED'});
});

test('role changes deny old access, ordinary trust may issue a session at the new role version',async t=>{
 const f=await fixture(t);const first=await f.service.consume(f.proof(await f.service.issue(f.input)));
 const claims={sid:first.sid,sub:first.uid,iid:first.iid,rv:first.roleVersion};
 await f.db.exec("UPDATE p22_stage26.authority SET role_version=2 WHERE uid='u'");
 await assert.rejects(assertBoundSession(f.db,claims,101),{code:'SESSION_REVOKED'});
 const next=await f.service.consume(f.proof(await f.service.issue(f.input)));
 assert.equal(next.roleVersion,2);
});
