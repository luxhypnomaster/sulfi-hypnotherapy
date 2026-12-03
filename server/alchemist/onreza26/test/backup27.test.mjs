import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdtemp, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {BackupLedger,backupHash} from '../adapters/backup_storage.mjs';
import {BackupService,retentionPlan} from '../adapters/backup_service.mjs';
import {capturePostgres,restorePostgres} from '../adapters/backup_postgres.mjs';
import archive from '../../experimental/backup22.cjs';
import {handler} from '../compute.mjs';
import {fixture} from './support.mjs';

test('closed storage and isolated PostgreSQL, exact bigint, media reused, grants quarantined, independent recovery ACK',async t=>{
 const fixtureDb=await fixture(); t.after(fixtureDb.close);
 const {pool,repo,session,claims}=fixtureDb;
 await repo.migrate({packageMedia:true,driveVault:true});
 await fixtureDb.owner();
 const a=claims(session);
 const reader=await repo.restore(fixtureDb.proof('synthetic-reader'),'reader-iid','login',{allowNew:true});
 await pool.query("UPDATE p22_stage26.installation_security SET blocked=true");
 await pool.query("INSERT INTO p22_stage26.installation_security VALUES ($1,true,19)",[reader.iid]);
 await pool.query("INSERT INTO p22_stage26.outbox (id,key,version,payload) OVERRIDING SYSTEM VALUE VALUES (9007199254740997,'exact',9007199254740998,NULL)");
 await pool.query("INSERT INTO p22_stage26.drive_oauth_vault(client_id,folder_id,owner_permission_id,encrypted_refresh_token) VALUES ('fixture','fixture','fixture','do-not-export-vault')");
 const bytes=Buffer.alloc(262144+41,49), sha=backupHash(bytes);
 for(const id of ['one','two']) await pool.query(
  "INSERT INTO p22_stage26.published_media VALUES ($1,'r1',$2,$3,'audio/wav','synthetic-original')",[id,sha,bytes.length]);
 const snapshot=fixtureDb.snapshot();
 snapshot.items=['one','two'].map(contentId=>({contentId,revisionId:'r1',sha256:sha,
  byteLength:bytes.length,mime:'audio/wav',dependencies:[]}));
 await repo.publish(a,{requestId:'publish',snapshot,expectedRevision:0},{committedMedia:true});

 const root=await mkdtemp(join(tmpdir(),'p22-backup-qa-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const ledgerRoot=join(root,'journal'), vault=join(root,'closed');
 await mkdir(ledgerRoot,{mode:0o700}); await mkdir(vault,{mode:0o700});
 let objects=0,sourceReads=0,budget=null,loseOnce=true,free=1000000000n;
 const key=randomBytes(32), journalKey=randomBytes(32);
 const storage={privateVerified:true,capacity:async()=>free,
  async reserve() { return 'object-'+ ++objects; },
  async put(cipher,{objectId:id,bytes,sha256}) {
   try { await writeFile(join(vault,id),cipher,{mode:0o600,flag:'wx'}); }
   catch(error) {
    assert.equal(error.code,'EEXIST');
    assert.deepEqual(await readFile(join(vault,id)),cipher);
   }
   if(loseOnce) { loseOnce=false; throw Object.assign(Error('lost receipt'),{code:'DRIVE_NETWORK'}); }
   return {id,bytes,sha256};
  },
  read:ref=>readFile(join(vault,ref.id)),
 };
 let now=Date.UTC(2026,11,1);
 function service() {
  return new BackupService({repository:repo,storage,ledger:new BackupLedger(ledgerRoot,journalKey),key,clock:()=>now,
   budget:async()=>budget,mediaStore:{async readRange(id,descriptor,start,length) {
    sourceReads++;
    assert.equal(id,'synthetic-original'); assert.equal(descriptor.sha256,sha);
    return bytes.subarray(start,start+length);
   }}});
 }
 let backup=service();
 await assert.rejects(backup.handle(claims(reader),'list',{}),{code:'SESSION_REVOKED'});
 const activeReader=await repo.restore(fixtureDb.proof('synthetic-active-reader'),'second-reader','login',{allowNew:true});
 await assert.rejects(backup.handle(claims(activeReader),'list',{}),{code:'BACKUP_DENIED'});
 const api=createServer(handler({env:{P22_SERVICE_MODE:'NORMAL'},repository:repo,sessionKey:fixtureDb.key,clock:fixtureDb.clock,enabled:true,backup}));
 api.listen(0,'127.0.0.1'); await once(api,'listening');
 t.after(()=>{api.closeAllConnections();api.close();});
 const send=async(path,payload,token=fixtureDb.token())=>fetch('http://127.0.0.1:'+api.address().port+'/_staging/admin/backup/'+path,
  {method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(payload)});
 assert.equal((await send('list',{},'bad')).status,401);
 await assert.rejects(backup.handle(a,'create',{requestId:'create-a'}),{code:'DRIVE_NETWORK'});
 assert.equal(objects,1);
 backup=service();
 const response=await send('create',{requestId:'create-a'});
 const first=await response.json();
 assert.equal(response.status,200,JSON.stringify(first));
 assert.equal(first.status,'PASS');
 assert.equal(objects,2); assert.equal(sourceReads,4);
 const envelope=archive.decrypt(await readFile(join(vault,'object-2')),key);
 assert.match(envelope.groups.database.tables.outbox.join(''),/900719925474099[78]/);
 assert.equal(envelope.groups.database.tables.drive_oauth_vault,undefined);
 assert.equal(envelope.groups.assets.length,1);
 assert.equal((await readFile(join(vault,'object-2'))).includes(Buffer.from('synthetic-alice')),false);
 backup=service();
 assert.deepEqual(await backup.handle(a,'create',{requestId:'create-a'}),first);
 await assert.rejects(backup.handle(a,'tick',{requestId:'create-a'}),{code:'BACKUP_REQUEST_CONFLICT'});
 assert.equal((await backup.handle(a,'create',{requestId:'reuse'})).reused,true);

 await pool.query("INSERT INTO p22_stage26.receipts VALUES ('new','sha','{}')");
 now+=3600000;
 assert.equal((await backup.handle(a,'tick',{requestId:'defer'})).status,'DEFERRED');
 now+=86400000;
 const next=await backup.handle(a,'tick',{requestId:'daily'});
 assert.equal(next.status,'PASS'); assert.notEqual(next.backupId,first.backupId);
 assert.equal(objects,3); assert.equal(sourceReads,4);
 assert.equal((await backup.handle(a,'maintenance',{requestId:'unknown',backupId:next.backupId})).status,'SKIPPED');
 const tested=await backup.handle(a,'restore-test',{requestId:'verify-new',backupId:next.backupId});
 assert.equal(tested.restore.databaseVerified,true);
 assert.equal(tested.restore.activePrivileges,0);
 assert.equal(tested.restore.activeSessions,0);
 assert.equal(tested.restore.unblockedInstallations,0);
 assert.equal(tested.restore.mediaVerified,1);
 assert.equal((await backup.handle(a,'retention-plan',{requestId:'budget-missing',backupId:next.backupId})).status,'BLOCKED');
 budget={verified:true,capacityOk:true,source:'observed',asOf:now,periodEnd:now+3600000,
  remainingPercent:15,restoreAffordable:true,verifyAffordable:true,cleanupAffordable:true};
 assert.equal((await backup.handle(a,'retention-plan',{requestId:'plan',backupId:next.backupId})).status,'PLAN_ONLY');
 await assert.rejects(backup.recordRecovery({requestId:'premature',backupId:next.backupId,
  outcome:'PASS',externalReceipt:'receipt-1',targetRef:'synthetic'}),{code:'RECOVERY_PREPARATION_REQUIRED'});
 const operator=async(...args)=>{
  const {stdout}=await promisify(execFile)(process.execPath,
   [new URL('../backup-operator.mjs',import.meta.url).pathname,...args],
   {env:{...process.env,P22_ENVIRONMENT:'staging',P22_BACKUP:'enabled',P22_BACKUP_LEDGER_DIR:ledgerRoot,
    P22_BACKUP_OPERATOR_DIR:vault,P22_BACKUP_ENCRYPTION_KEY:key.toString('base64'),
    P22_BACKUP_LEDGER_KEY:journalKey.toString('base64')}});
  return JSON.parse(stdout);
 };
 assert.equal((await operator('inventory',next.backupId)).encryptedMedia.length,1);
 const destination=join(vault,'restore-isolated');
 const restored=await operator('prepare',next.backupId,'isolated');
 assert.equal(restored.status,'PASS');
 assert.deepEqual(await readFile(join(destination,'media',sha)),bytes);
 const isolated=new PGlite(join(destination,'postgres'));
 try {
  const values=(await isolated.query("SELECT role,role_version::text AS version FROM p22_stage26.authority")).rows;
  assert.ok(values.every(value=>value.role==='CLIENT' && Number(value.version)>1));
  assert.equal((await isolated.query("SELECT id::text FROM p22_stage26.outbox WHERE key='exact'")).rows[0].id,'9007199254740997');
 } finally { await isolated.close(); }
 const recovery=await operator('record',next.backupId,'synthetic-event','PASS','synthetic-receipt',
  'restore-isolated',restored.eventId);
 const pending=await (await send('list',{})).json();
 assert.equal(pending.recoveryAlert,true);
 assert.deepEqual(pending.unacknowledgedRecovery,[
  {eventId:recovery.eventId,at:pending.lastRecovery.at,status:'PASS'},
 ]);
 const ack={requestId:'ack-1',eventId:recovery.eventId};
 assert.deepEqual(await (await send('ack',ack)).json(),{status:'PASS',eventId:recovery.eventId});
 assert.deepEqual(await backup.handle(a,'ack',ack),{status:'PASS',eventId:recovery.eventId});
 const seen=await service().handle(a,'list',{});
 assert.equal(seen.recoveryAlert,false);
 assert.deepEqual(seen.unacknowledgedRecovery,[]);
 const last=(await service().handle(a,'list',{})).lastRecovery;
 assert.equal(last.eventId,recovery.eventId);

 await pool.query("INSERT INTO p22_stage26.receipts VALUES ('pending','sha','{}')");
 free=null;
 await assert.rejects(backup.handle(a,'create',{requestId:'no-capacity'}),{code:'BACKUP_CAPACITY_UNKNOWN'});
 assert.equal((await backup.handle(a,'retention-plan',{requestId:'pending-other',backupId:next.backupId})).status,'BLOCKED');

 const corrupted=Buffer.from(await readFile(join(vault,'object-1'))); corrupted[30]^=1;
 await writeFile(join(vault,'object-1'),corrupted);
 await assert.rejects(backup.handle(a,'verify',{requestId:'detect-failure',backupId:next.backupId}),{code:'BACKUP_READBACK_MISMATCH'});
 assert.equal((await backup.handle(a,'retention-plan',{requestId:'after-failure',backupId:next.backupId})).status,'BLOCKED');

 await pool.query('CREATE TABLE p22_stage26.unknown_grants (id integer)');
 await assert.rejects(capturePostgres(repo,async()=>{}),{code:'BACKUP_SCHEMA_UNSUPPORTED'});
 // Guard also exists at the SQL restore boundary, independently of CLI paths.
 await assert.rejects(restorePostgres(envelope.groups.database,fixtureDb.db),{code:'RESTORE_TARGET_EXISTS'});
});

test('retention unions seven ordinary, three restored, six UTC monthly and pinned copies',()=>{
 const now=Date.UTC(2026,10,27);
 const records=Array.from({length:15},(_,index)=>({backupId:'recent-'+index,createdAt:now-index*60000,
  integrity:{status:'PASS'},restore:index%4===0?{status:'PASS'}:null}));
 for(let i=1;i<=7;i++) records.push({backupId:'month-'+i,createdAt:Date.UTC(2026,10-i,1),
  integrity:{status:'PASS'},restore:{status:'PASS'}});
 records.push({backupId:'unknown',createdAt:now-10000000000,integrity:{status:'UNKNOWN'}});
 const plan=retentionPlan(records,{'month-7':true},now);
 assert.ok(['recent-0','recent-6','recent-8','month-1','month-5','month-7','unknown'].every(id=>plan.protected.includes(id)));
 assert.ok(plan.candidates.includes('recent-7')); assert.ok(plan.candidates.includes('month-6'));
 assert.ok(!plan.candidates.includes('month-5'));
});
