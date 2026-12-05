import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {readFile,mkdtemp,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PGlite} from '@electric-sql/pglite';
import {BackupService} from '../../adapters/backup_service.mjs';
import {BackupLedger} from '../../adapters/backup_storage.mjs';
import {digest} from '../../core/contracts.mjs';
import contract from './SCHEMA_CONTRACT.json' with {type:'json'};

test('controlled R1 BackupService publishes authenticated archive evidence and restores only to quarantine',async t=>{
 const db=new PGlite(),root=await mkdtemp(join(tmpdir(),'r1-service-'));
 t.after(async()=>{await db.close();await rm(root,{recursive:true,force:true});});
 for(const path of ['../../sql/001_staging.sql','../../sql/003_installation_authority.sql','../../sql/005_package_admission.sql','../../sql/006_package_media.sql','../../sql/007_capsules_v2.sql',...contract.migrations.map(m=>'./'+m.file)])
  await db.exec(await readFile(new URL(path,import.meta.url),'utf8'));
 await db.exec("INSERT INTO p22_stage26.identities VALUES ('o','https://accounts.google.com','owner-root'); INSERT INTO p22_stage26.authority(uid,role,role_version) VALUES ('o','OWNER',1); INSERT INTO p22_stage26.iam_user_security(uid) VALUES ('o'); UPDATE p22_stage26.iam_security_state SET revision=7,recovery_status='READY' WHERE scope='global'");
 const repo={pool:{connect:async()=>({query:db.query.bind(db),release:()=>{}})}};
 const objects=new Map(),proofs=new Map(),claims={sub:'o',iid:'i'};
 let failPublish=true,allowed=true,seq=0;
 const journal=join(root,'journal');await mkdir(journal,{mode:0o700});
 const ledger=new BackupLedger(journal,randomBytes(32));
 const r1={mode:'CONTROLLED',scope:'stage',epoch:'e1',ownerSubjects:['owner-root'],
  authorize:async(c,client)=>{
   if(!allowed)throw Object.assign(Error('denied'),{code:'BACKUP_DENIED'});
   if(client)await client.query("SELECT revision FROM p22_stage26.iam_security_state WHERE scope='global' FOR UPDATE");
   return {uid:c.sub,iid:c.iid,product:'MASTER',role:'OWNER'};
  },
  publishArchive:async proof=>{if(failPublish)return false;proofs.set(proof.backupId,structuredClone(proof));return true;},
  verifyArchive:async proof=>proofs.has(proof.backupId)&&digest(proofs.get(proof.backupId))===digest(proof)};
 const service=new BackupService({repository:repo,ledger,key:randomBytes(32),r1,storage:{
  privateVerified:true,capacity:async()=>1000000000n,reserve:async()=>String(++seq),
  put:async(bytes,{objectId,sha256,bytes:n})=>{objects.set(objectId,Buffer.from(bytes));return {id:objectId,sha256,bytes:n};},
  read:async ref=>objects.get(ref.id)
 }});
 await assert.rejects(service.handle(claims,'create',{requestId:'one'}),{code:'BACKUP_R1_ARCHIVE_UNVERIFIED'});
 assert.equal((await service.handle(claims,'list',{})).items.length,0);
 failPublish=false;
 const receipt=await service.handle(claims,'create',{requestId:'one'});
 assert.equal(receipt.status,'PASS');assert.equal(objects.size,1);
 assert.equal(proofs.get(receipt.backupId).roleArchive.revision,'7');
 const restored=await service.handle(claims,'restore-test',{requestId:'restore',backupId:receipt.backupId});
 assert.equal(restored.restore.iamEvidence.recoveryStatus,'QUARANTINED');
 assert.equal(restored.restore.activePrivileges,0);
 proofs.clear();
 await assert.rejects(service.handle(claims,'verify',{requestId:'reject',backupId:receipt.backupId}),{code:'BACKUP_R1_ARCHIVE_UNVERIFIED'});
 allowed=false;
 await assert.rejects(service.handle(claims,'list',{}),{code:'BACKUP_DENIED'});
});
