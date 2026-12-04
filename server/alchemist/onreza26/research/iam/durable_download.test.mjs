import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {generateKeyPairSync,sign} from 'node:crypto';
import {digest} from '../../core/contracts.mjs';
import {packageManifest} from '../../core/package_manifest.mjs';
import {opaqueProof,resumeDigest,parseInstallationKey,resumeTranscript} from './resume_crypto.mjs';
import {ResumeRepository} from './resume_repository.mjs';
import {bindOrdinaryDownload,assertOrdinaryDownload} from './durable_download.mjs';
import {appendSecurityMutation,lockSecurityRevision} from './security_revision.mjs';
import {quarantineRestoredIam} from './restore_quarantine.mjs';
async function fixture(t){
 const db=new PGlite(); t.after(()=>db.close());
 for(const path of ['../../sql/001_staging.sql','../../sql/003_installation_authority.sql','../../sql/005_package_admission.sql','../../sql/006_package_media.sql','../../sql/007_capsules_v2.sql','./009_iam_trust_preview.sql','./010_iam_cutover_preview.sql','./011_iam_operations_preview.sql','./012_iam_auth_ephemeral_preview.sql'])
  await db.exec(await readFile(new URL(path,import.meta.url),'utf8'));
 await db.exec("UPDATE p22_stage26.iam_security_state SET recovery_status='READY' WHERE scope='global'");
 const repository={async transaction(fn){await db.exec('BEGIN ISOLATION LEVEL SERIALIZABLE');try{const r=await fn(db);await db.exec('COMMIT');return r;}catch(e){await db.exec('ROLLBACK');throw e;}}};
 const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
 const der=publicKey.export({format:'der',type:'spki'}),fingerprint=parseInstallationKey(der.toString('base64url')).fingerprint,secret=opaqueProof();
 await db.exec("INSERT INTO p22_stage26.identities VALUES ('u','synthetic','u'); INSERT INTO p22_stage26.authority(uid) VALUES ('u'); INSERT INTO p22_stage26.installations(iid) VALUES ('i'); INSERT INTO p22_stage26.installation_security VALUES ('i',false,1); INSERT INTO p22_stage26.iam_user_security(uid) VALUES ('u')");
 await db.query("INSERT INTO p22_stage26.iam_installation_identity(iid,product,device_mode,key_id,public_key_spki,key_fingerprint,verification_method,verification_policy_revision,package_name,signer_sha256,verified_at) VALUES ('i','CLIENT','PERSONAL','k',$1,$2,'synthetic',1,'synthetic.package',$2,CURRENT_TIMESTAMP)",[new Uint8Array(der),fingerprint]);
 await db.exec("INSERT INTO p22_stage26.iam_trust_links(uid,iid,product,device_mode,status,confirmed_at) VALUES ('u','i','CLIENT','PERSONAL','ACTIVE',CURRENT_TIMESTAMP)");
 await db.query("INSERT INTO p22_stage26.iam_session_families(family_id,uid,iid,trust_revision,installation_generation,user_generation,key_version,resume_digest) VALUES ('f','u','i',1,1,1,1,$1)",[resumeDigest(secret)]);
 let now=100;
 const resume=new ResumeRepository(repository,{environment:'test',audience:'p22',clock:()=>now});
 async function session(){
  const ch=await resume.issue({familyId:'f',secret});
  const s=await resume.consume({familyId:'f',secret,challengeId:ch.challengeId,signature:sign('sha256',resumeTranscript(ch),privateKey).toString('base64url')});
  return {sid:s.sid,sub:s.uid,iid:s.iid,rv:s.roleVersion};
 }
 const claims=await session(),root={contentId:'root',revisionId:'r1',sha256:'a'.repeat(64)};
 const descriptor={contentId:'audio',revisionId:'r1',sha256:'b'.repeat(64),byteLength:100,mime:'audio/wav'};
 const snapshot={scope:'client:public',catalogRevision:1,items:[root,descriptor]},snapshotHash=digest(snapshot),snapshotId='sha256-'+snapshotHash;
 await db.query("INSERT INTO p22_stage26.snapshots VALUES($1,'client:public',$2,$3)",[snapshotId,snapshotHash,snapshot]);
 await db.query("INSERT INTO p22_stage26.heads VALUES('client:public',1,$1,$2)",[snapshotHash,{scope:'client:public',snapshotId,snapshotHash,catalogRevision:1}]);
 const manifest={schemaVersion:1,root,files:[descriptor]},manifestHash=digest(manifest),operationId='download-1';
 const packet={operationId,direction:'download',snapshotId,manifestHash,manifest};
 await db.query("INSERT INTO p22_stage26.package_admissions(uid,iid,operation_id,role_version,installation_generation,direction,manifest_hash,fingerprint,manifest,expires_at) VALUES ('u','i',$1,1,1,'download',$2,$3,$4,1000)",[operationId,manifestHash,packageManifest(packet).fingerprint,packet]);
 const request={operationId,manifestHash,file:{...descriptor,offset:50,length:50}};
 const bind=(allow=true)=>repository.transaction(c=>bindOrdinaryDownload(c,claims,operationId,now,async()=>allow));
 const read=(who,req=request)=>repository.transaction(c=>assertOrdinaryDownload(c,who,req,now));
 return {db,repository,claims,session,bind,read,request,descriptor,snapshotId,root,setClock:v=>now=v};
}
test('ordinary immutable download resumes after 30 days, catalog/role change; no new entitlement check',async t=>{
 const f=await fixture(t); await assert.rejects(f.bind(false));await f.bind();
 await f.db.exec("UPDATE p22_stage26.heads SET version=2,payload='{}'; UPDATE p22_stage26.authority SET role_version=2 WHERE uid='u'");
 f.setClock(100+30*86400);
 await assert.rejects(f.read(f.claims));
 const newClaims=await f.session();
 assert.equal(newClaims.rv,2);
 assert.equal((await f.read(newClaims)).length,50);
 await assert.rejects(f.read(newClaims,{...f.request,file:{...f.request.file,length:51}}),{code:'IAM_DOWNLOAD_RANGE_DENIED'});
 await assert.rejects(f.read(newClaims,{...f.request,manifestHash:'f'.repeat(64)}),{code:'IAM_DOWNLOAD_PIN_MISMATCH'});
 await f.db.exec("UPDATE p22_stage26.package_admissions SET cancelled=true");
 await assert.rejects(f.read(newClaims));
});
test('explicit security content denial or trust change halts an already admitted download',async t=>{
 const f=await fixture(t);await f.bind();
 await f.read(f.claims);
 await f.repository.transaction(async c=>{
  await lockSecurityRevision(c);
  const rev=await appendSecurityMutation(c,{eventType:'CONTENT_DENIED',actorUid:'u',reasonCode:'SYNTHETIC'});
  await c.query("INSERT INTO p22_stage26.iam_content_denials(pin_kind,pin_hash,security_revision,reason_code) VALUES('BLOB',$1,$2,'SYNTHETIC')",[f.descriptor.sha256,rev]);
 });
 await assert.rejects(f.read(f.claims),{code:'IAM_CONTENT_SECURITY_DENIED'});
 await f.db.exec("DELETE FROM p22_stage26.iam_content_denials; UPDATE p22_stage26.iam_trust_links SET revision=2 WHERE uid='u' AND iid='i'; UPDATE p22_stage26.iam_session_families SET trust_revision=2 WHERE family_id='f'");
 await assert.rejects(f.read(f.claims)); // even newly valid session/family cannot revive old binding
});

test('restored downloads remain cancelled and renewal is closed until independent recovery',async t=>{
 const f=await fixture(t);await f.bind();
 await f.repository.transaction(c=>quarantineRestoredIam(c,{operations:true}));
 await assert.rejects(f.read(f.claims));
 await assert.rejects(f.session());
 const saved=(await f.db.query("SELECT cancelled FROM p22_stage26.package_admissions WHERE operation_id='download-1'")).rows[0];
 assert.equal(saved.cancelled,true);
 const count=(await f.db.query('SELECT count(*) n FROM p22_stage26.iam_download_bindings')).rows[0];
 assert.equal(Number(count.n),1); // archival evidence preserved; no active byte grant
});
