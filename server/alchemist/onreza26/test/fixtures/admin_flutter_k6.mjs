import {randomBytes} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {handler} from '../../compute.mjs';
import {PostgresRepository} from '../../adapters/postgres.mjs';
import {StagingAdmin} from '../../adapters/staging_admin.mjs';
import {AdminV1} from '../../adapters/admin_v1.mjs';
import {BackupLedger} from '../../adapters/backup_storage.mjs';
import {BackupService} from '../../adapters/backup_service.mjs';
import {fail} from '../../core/security.mjs';
import {fixture} from '../support.mjs';

if (process.env.P22_TEST_FLUTTER !== 'loopback-only') process.exit(2);
const sample=await fixture();
await sample.repo.migrate({adminV1:true,capsulesV2:true,packageMedia:true});
const now=()=>sample.clock()*1000, initial=now();
const audience='fixture-p22-k6';
const owners=['fixture-admin-a','fixture-admin-b'], reader='fixture-client';
const repository=new PostgresRepository(sample.pool,{
 clock:sample.clock,googleAudience:audience,ownerSubjects:owners,adminV1:true,iamLookupKey:randomBytes(32),
});
const snapshot=sample.snapshot();
snapshot.items=['A','B','C'].map((id,i)=>({
 ...snapshot.items[0],contentId:'program-slot-'+id,
 capsuleRoots:[{type:'template',logicalId:'program-'+(i===2?'two':'one')}],
 mime:'application/zip',byteLength:256,title:'Одинаковое название',
}));
await repository.transaction(db=>repository.commitCatalogSnapshot(db,snapshot));
async function repair() {
 for(const item of snapshot.items) await sample.pool.query(
  "INSERT INTO p22_stage26.published_media VALUES ($1,$2,$3,256,'application/zip','synthetic-ref') ON CONFLICT DO NOTHING",
  [item.contentId,item.revisionId,item.sha256]);
}
await repair();
const root=await mkdtemp(join(tmpdir(),'p22-k6-flutter-'));
const ledger=new BackupLedger(root,randomBytes(32));
const backupId='backup-'+'a'.repeat(64), recoveryFirst='f0000000-0000-4000-8000-000000000001';
const recoveryNew='f0000000-0000-4000-8000-000000000002';
const restoreAt=initial-7200000,lastPass=initial-5000000,failed=initial-4000000;
await ledger.run(async(state,save)=>{
 state.historyKnown=true;
 state.records[backupId]={backupId,createdAt:initial-86400000,reference:{bytes:512,manifestHash:'b'.repeat(64)},
  blobs:[],integrity:{status:'FAIL',at:failed},restore:{status:'PASS',at:restoreAt}};
 state.events=[
  {eventId:'f0000000-0000-4000-8000-000000000004',action:'command',status:'PASS',backupId,at:restoreAt,
   receipt:{stage:'restore-test',restore:{at:restoreAt}}},
  {eventId:'f0000000-0000-4000-8000-000000000003',action:'command',status:'PASS',backupId,at:lastPass,
   receipt:{stage:'verify'}},
  {eventId:recoveryFirst,action:'emergency-recovery',status:'PASS',backupId,at:initial-3000},
 ];
 await save();
});
let providerCalls=0,quota='79';
const backup=new BackupService({repository,storage:{privateVerified:true},ledger,key:randomBytes(32),clock:now});
const management=new AdminV1(repository,{key:sample.key,backup,eventsEnabled:true,driveBinding:'synthetic-k6',
 driveQuota:async()=>{
  providerCalls++;
  if(quota==='fail') throw Error('unavailable-fixture');
  return {usedBytes:String(BigInt(quota)*100000000000000000n),limitBytes:'10000000000000000000'};
 },
});
const off={handle:(_claims,action)=> {
 if(action==='overview') fail('NOT_FOUND',404);
 fail('STAGING_UNAVAILABLE',503);
}};
let mode='online';
const legacy=new StagingAdmin(repository);
const adminV1={handle:(claims,action,body)=>{
 if(action==='overview'&&mode==='fail') fail('STAGING_UNAVAILABLE',503);
 if(action==='overview'&&mode==='wrong404') fail('CUSTOM_NOT_FOUND',404);
 if(action==='overview'&&mode==='malformed') return {scope:'client:other',schemaVersion:1};
 if(action==='overview'&&mode==='off') return off.handle(claims,action,body);
 return management.handle(claims,action,body);
}};
const application=handler({env:{P22_SERVICE_MODE:'NORMAL'},repository,sessionKey:sample.key,enabled:true,clock:sample.clock,backup,adminV1,admin:legacy,
 verifyGoogleIdentity:async subject=>{
  if(![...owners,reader].includes(subject)) fail('AUTH_REQUIRED',401);
  return {iss:'https://accounts.google.com',kind:'google-identity',aud:audience,sub:subject,
   exp:sample.clock()+260,email:subject+'@sample.invalid'};
 },
});
const server=createServer(async(req,res)=>{
 if(req.url?.startsWith('/fixture/')){
  try {
   const [action,arg]=req.url.slice('/fixture/'.length).split('/');
   switch(action) {
    case 'time': sample.advance(Number(arg));break;
    case 'mode': mode=arg;break;
    case 'quota': quota=arg;break;
    case 'add-recovery':
     await ledger.run(async(state,save)=>{
      state.events.push({eventId:recoveryNew,action:'emergency-recovery',status:'PASS',backupId,at:now()});
      await save();
     });break;
    case 'corrupt': await sample.pool.query(
     'DELETE FROM p22_stage26.published_media WHERE content_id=$1',['program-slot-B']);break;
    case 'repair': await repair();break;
    case 'status': break;
    default: throw Error('Unknown fixture operation');
   }
   const {rows:[row]}=await sample.pool.query(`SELECT
    (SELECT count(*)::int FROM p22_stage26.receipts WHERE key LIKE 'catalog-integrity:%') AS "integrityReceipts",
    (SELECT count(*)::int FROM p22_stage26.admin_contact_ack) AS "contactAcks",
    (SELECT count(*)::int FROM p22_stage26.admin_contact_events) AS "contactEvents"`);
   res.end(JSON.stringify({now:now(),providerCalls,...row}));return;
  } catch(error) {
   res.statusCode=500;res.end(JSON.stringify({error:error.code??'FIXTURE_FAILURE'}));return;
  }
 }
 await application(req,res);
});
server.listen(0,'127.0.0.1');
await once(server,'listening');
process.stdin.resume();
process.stdin.once('end',async()=>{
 server.closeAllConnections();
 await new Promise(resolve=>server.close(resolve));
 await sample.close();
 await rm(root,{recursive:true,force:true});
});
console.log(JSON.stringify({port:server.address().port,now:initial,backupId,recoveryFirst,recoveryNew,restoreAt,lastPass,failed}));
