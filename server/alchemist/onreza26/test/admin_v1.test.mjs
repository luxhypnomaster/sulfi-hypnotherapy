import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {once} from 'node:events';
import test from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {handler} from '../compute.mjs';
import {AdminV1,adminV1Routes} from '../adapters/admin_v1.mjs';
import {capturePostgres,restorePostgres} from '../adapters/backup_postgres.mjs';
import {PostgresRepository} from '../adapters/postgres.mjs';
import {fail} from '../core/security.mjs';
import {fixture} from './support.mjs';

const audience='fixture-c7',owner='c7-owner',reader='c7-reader';

async function setup(t,{enabled=true,events=true,iam=true,inject,driveQuota=null}={}) {
 const f=await fixture();t.after(f.close);
 await f.repo.migrate(enabled?{adminV1:true,capsulesV2:true}:{});
 const repository=new PostgresRepository(f.pool,{clock:f.clock,inject,googleAudience:audience,
  ownerSubjects:[owner],adminV1:enabled,iamLookupKey:randomBytes(32)});
 const management=enabled?new AdminV1(repository,{key:f.key,eventsEnabled:events,iamWritesEnabled:iam,
  driveQuota,driveBinding:driveQuota?'synthetic-quota-binding':null}):null;
 const server=createServer(handler({env:{P22_SERVICE_MODE:'NORMAL'},repository,sessionKey:f.key,enabled:true,clock:f.clock,adminV1:management,
  verifyGoogleIdentity:async subject=>{
   if(!/^c7-[a-z0-9-]+$/.test(subject??'')) fail('AUTH_REQUIRED',401);
   return {iss:'https://accounts.google.com',kind:'google-identity',aud:audience,sub:subject,
    exp:f.clock()+270,email:subject+'@sample.invalid'};
  }})).listen(0,'127.0.0.1');
 await once(server,'listening');t.after(()=>server.close());
 const post=async(path,body,bearer,expected=200)=>{
  const response=await fetch('http://127.0.0.1:'+server.address().port+'/_staging/'+path,{
   method:'POST',headers:{...(bearer?{Authorization:'Bearer '+bearer}:{}),'Content-Type':'application/json'},
   body:JSON.stringify(body),
  });
  const result=await response.json();
  assert.equal(response.status,expected,path+' '+JSON.stringify(result));
  return result;
 };
 let issued=0;
 const login=(subject,iid=subject+'-device')=>post('session/google',{
  installationId:iid,requestId:'login-'+(++issued)},subject);
 const writer=await login(owner),client=await login(reader);
 const admin=(path,body={},token=writer.token,status=200)=>post('admin/'+path,body,token,status);
 const contact=(q,token=client.token,status=200)=>post('contact/v1/ingest',q,token,status);
 const installHead=(snapshot)=>repository.transaction(db=>repository.commitCatalogSnapshot(db,snapshot));
 return {...f,repository,post,writer,client,admin,contact,login,installHead};
}
const metric=(overview,section,id)=>overview.sections.find(v=>v.id===section).metrics[id];

test('C7 profile is opt-in and denies unauthenticated or ordinary clients on every admin route',async t=>{
 const off=await setup(t,{enabled:false});
 assert.deepEqual(await off.admin('overview-v1',{},off.writer.token,404),{error:'NOT_FOUND'});
 assert.equal((await off.pool.query("SELECT to_regclass('p22_stage26.admin_tracking') AS t")).rows[0].t,null);
 const f=await setup(t,{events:false,iam:false});
 for(const route of adminV1Routes.keys()) {
  const path=route.replace('/_staging/','');
  if(['contact/v1/ingest','ratings/v1/ingest','ratings/v1/epoch','admin/iam-role'].includes(path)) {
   assert.deepEqual(await f.post(path,{},f.writer.token,404),{error:'NOT_FOUND'});
  } else {
   assert.deepEqual(await f.post(path,{},undefined,401),{error:'AUTH_REQUIRED'});
   if(path.startsWith('admin/')) assert.deepEqual(await f.post(path,{},f.client.token,403),{error:'ADMIN_SCOPE_DENIED'});
  }
 }
 const overview=await f.admin('overview-v1');
 assert.deepEqual(overview,JSON.parse(await readFile(new URL('fixtures/admin-overview-v1.json',import.meta.url))));
 assert.equal(overview.schemaVersion,1);
 assert.deepEqual(overview.sections.map(s=>s.id),['publications','catalog','statistics','operations','server','users','backups']);
 assert.equal(metric(overview,'users','registeredAccounts').value,2);
 for(const [section,id] of [['users','newAccounts48h'],['publications','publicationErrors'],
  ['server','costs'],['server','kv'],['backups','lastBackup'],['operations','activeIncidents']]) {
  const m=metric(overview,section,id);
  assert.equal(m.value,null);assert.equal(m.state,'unavailable');
  assert.equal(typeof m.reasonCode,'string');
 }
 assert.deepEqual(await f.admin('overview-v1',{scope:'other'},f.writer.token,422),{error:'ADMIN_REQUEST_INVALID'});
 assert.deepEqual(await f.admin('overview-v1',{unexpected:'x'.repeat(8500)},f.writer.token,413),{error:'BODY_TOO_LARGE'});
});

test('Drive quota uses cached, scoped provider evidence and only an explicit refresh contacts the adapter',async t=>{
 let calls=0,broken=false,release;
 const waiting=new Promise(resolve=>{release=resolve;});
 let started;
 const began=new Promise(resolve=>{started=resolve;});
 const f=await setup(t,{driveQuota:async()=>{
  calls++;started();await waiting;
  if(broken) throw Error('private provider details');
  return {usedBytes:'90071992547409930',limitBytes:'100000000000000000'};
 }});
 assert.equal(metric(await f.admin('overview-v1'),'server','drive').value,null);
 assert.equal(calls,0);
 const refreshing=f.admin('resources-refresh');
 await began;
 assert.deepEqual(await f.admin('resources-refresh',{},f.writer.token,429),{error:'RESOURCE_REFRESH_NOT_DUE'});
 release();
 const observed=await refreshing;
 assert.equal(observed.drive.state,'problem');
 assert.equal(observed.drive.value.usedBytes,'90071992547409930');
 assert.equal(metric(await f.admin('overview-v1'),'server','drive').observedAt,observed.drive.observedAt);
 assert.equal(calls,1);
 broken=true;f.advance(62);
 const retained=await f.admin('resources-refresh');
 assert.equal(retained.refresh,'UNAVAILABLE');
 assert.equal(retained.drive.observedAt,observed.drive.observedAt);
 assert.equal(retained.drive.reasonCode,'DRIVE_QUOTA_UNAVAILABLE');
 assert.ok(!JSON.stringify(retained).includes('private provider details'));
});

test('CONTACT-INTENT has independent counts, durable exact replay and concurrent exact ACK',async t=>{
 let failPhase=null;
 const f=await setup(t,{inject:async phase=>{
  if(phase===failPhase){failPhase=null;throw Error('controlled lost response');}
 }});
 const now=f.clock()*1000,base={occurredAt:now};
 const opened={...base,eventId:'opened',kind:'OPENED',channel:null};
 const telegram={...base,eventId:'telegram-handoff',kind:'HANDOFF',channel:'telegram'};
 const email={...base,eventId:'email-handoff',kind:'HANDOFF',channel:'email'};
 await f.contact(opened);
 failPhase='afterCommit';
 assert.deepEqual(await f.contact(telegram,f.client.token,503),{error:'STAGING_UNAVAILABLE'});
 const receipt=await f.contact(telegram);
 assert.deepEqual(await f.contact(telegram),receipt);
 assert.deepEqual(await f.contact({...telegram,channel:'email'},f.client.token,409),{error:'IDEMPOTENCY_CONFLICT'});
 assert.deepEqual(await f.contact({...email,email:'private@example.invalid'},f.client.token,422),{error:'CONTACT_EVENT_INVALID'});
 assert.deepEqual(await f.contact({...email,occurredAt:0},f.client.token,422),{error:'CONTACT_EVENT_TIME'});
 const page=await f.admin('contact-list',{before:null,limit:30});
 const shown=page.items.find(x=>x.kind==='HANDOFF');
 assert.equal(shown.channel,'telegram');
 assert.equal(Object.keys(shown).sort().join(','),'channel,eventKey,kind,occurredAt,receivedAt,seen');
 assert.deepEqual(page.view.keys,[shown.eventKey]);
 await f.contact(email);
 const after=await f.admin('contact-list',{before:null,limit:1});
 assert.notEqual(after.next,null);
 assert.equal((await f.admin('contact-list',{before:after.next,limit:2})).items.length,2);
 const unseen=await f.admin('statistics',{from:null,to:null});
 assert.deepEqual([unseen.contactOpens,unseen.telegramHandoffs,unseen.emailHandoffs,unseen.unseenContactTransitions],[1,1,1,2]);
 assert.equal(metric(await f.admin('overview-v1'),'statistics','unseenContactTransitions').state,'problem');
 const ack={requestId:'ack-first',eventKeys:[shown.eventKey],view:page.view};
 const differentDevice=(await f.login(owner,'owner-other-device')).token;
 assert.deepEqual(await f.admin('contact-ack',ack,differentDevice,409),{error:'CONTACT_VIEW_EXPIRED'});
 const accepted=await f.admin('contact-ack',ack);
 assert.deepEqual(await f.admin('contact-ack',ack),accepted);
 const stats=await f.admin('statistics',{from:null,to:null});
 assert.equal(stats.unseenContactTransitions,1);
 assert.equal((await f.admin('statistics',{from:now-60000,to:now+1})).period.complete,false);
 assert.equal((await f.admin('statistics',{from:now,to:now+1})).period.complete,true);
 for(let i=0;i<21;i++) await f.contact({...opened,eventId:'rate-'+i});
 assert.deepEqual(await f.contact({...opened,eventId:'rate-denied'},f.client.token,429),{error:'ADMIN_RATE_LIMITED'});
 assert.deepEqual(await f.contact(telegram),receipt);
});

test('IAM exact lookup and hierarchy use current SQL, compare versions and preserve installation blocks',async t=>{
 const f=await setup(t);
 const first=await f.admin('iam-detail');
 assert.equal(first.ownerComposition.configured,1);
 f.advance(1);
 assert.equal((await f.admin('iam-detail')).accountsObservedAt,first.accountsObservedAt);
 assert.notEqual((await f.admin('iam-detail',{refresh:true})).accountsObservedAt,first.accountsObservedAt);
 const lead=await f.login('c7-lead'),normal=await f.login('c7-normal'),editor=await f.login('c7-editor');
 const command=(requestId,sub,expectedRoleVersion,role,lead=false)=>({
  requestId,accountId:sub.uid,expectedRoleVersion,role,canManageSubordinateRoles:lead,
 });
 assert.equal((await f.admin('iam-lookup',{by:'verifiedEmail',value:'C7-LEAD@sample.invalid'})).account.accountId,lead.uid);
 assert.equal((await f.admin('iam-lookup',{by:'installationId',value:'c7-normal-device'})).account.accountId,normal.uid);
 assert.equal((await f.admin('iam-detail')).registeredAccounts,5);
 assert.deepEqual(await f.admin('iam-lookup',{by:'verifiedEmail',value:'missing@sample.invalid'}),{source:'authoritative-sql',account:null});
 assert.ok(!JSON.stringify(await f.admin('iam-lookup',{by:'accountId',value:lead.uid})).includes('sample.invalid'));
 const promoteLead=command('make-lead',lead,1,'ADMIN',true);
 const leadReceipt=await f.admin('iam-role',promoteLead);
 assert.deepEqual(await f.admin('iam-role',promoteLead),leadReceipt);
 assert.deepEqual(await f.admin('iam-role',{...promoteLead,role:'EDITOR',canManageSubordinateRoles:false},f.writer.token,409),{error:'IDEMPOTENCY_CONFLICT'});
 assert.deepEqual(await f.admin('overview-v1',{},lead.token,403),{error:'SESSION_REVOKED'});
 const currentLead=await f.login('c7-lead');
 await f.admin('iam-role',command('make-normal',normal,1,'ADMIN'),currentLead.token);
 const currentNormal=await f.login('c7-normal');
 assert.deepEqual(await f.admin('iam-role',command('ordinary-no',editor,1,'EDITOR'),currentNormal.token,403),{error:'IAM_ROLE_DENIED'});
 assert.deepEqual(await f.admin('iam-role',command('lead-cannot-raise',editor,1,'ADMIN',true),currentLead.token,403),{error:'IAM_ROLE_DENIED'});
 assert.deepEqual(await f.admin('iam-role',command('lead-cannot-owner',f.writer,1,'CLIENT'),currentLead.token,403),{error:'IAM_TARGET_PROTECTED'});
 assert.deepEqual(await f.admin('iam-role',command('no-owner',editor,1,'OWNER'),f.writer.token,422),{error:'IAM_ROLE_INVALID'});
 assert.deepEqual(await f.admin('iam-role',command('stale',normal,1,'CLIENT'),f.writer.token,409),{error:'IAM_ROLE_VERSION_CHANGED'});
 await f.pool.query(`INSERT INTO p22_stage26.installation_security VALUES('c7-editor-device',true,1)`);
 await f.admin('iam-role',command('set-editor',editor,1,'EDITOR'),currentLead.token);
 assert.equal((await f.admin('iam-lookup',{by:'installationId',value:'c7-editor-device'})).installations[0].blocked,true);
 assert.equal((await f.admin('iam-lookup',{by:'accountId',value:editor.uid})).account.role,'EDITOR');
 await f.pool.query("UPDATE p22_stage26.authority SET role='OWNER' WHERE uid=$1",[editor.uid]);
 assert.equal(metric(await f.admin('overview-v1'),'users','iamErrors').state,'problem');
 f.advance(8*86400);
 const currentOwner=await f.login(owner),newClient=await f.login('c7-new');
 await f.login('c7-new','c7-new-second-device');
 const counts=await f.admin('iam-detail',{},currentOwner.token);
 assert.deepEqual([counts.newAccounts24h,counts.newAccounts48h,counts.newAccounts7d],[1,1,1]);
 assert.equal(counts.registeredAccounts,6);
 assert.equal(counts.unauthorizedOwnerRows,1);
 assert.equal((await f.admin('iam-lookup',{by:'accountId',value:newClient.uid},currentOwner.token)).installations.length,2);
});

test('catalog integrity keeps last PASS, deduplicates active cause, and rebuilds the verified SQL fallback',async t=>{
 const f=await setup(t),id='catalog-module';
 const initial=f.snapshot(),base=initial.items[0];
 initial.items=[{...base,contentId:id,revisionId:'r1',mime:'application/zip',byteLength:10,
  capsuleRoots:[{type:'module',logicalId:'same-module'}]}];
 await f.pool.query('INSERT INTO p22_stage26.published_media VALUES($1,$2,$3,10,$4,$5)',
  [id,'r1',base.sha256,'application/zip','private-synthetic-file']);
 const head=await f.installHead(initial);
 const command=requestId=>({requestId,expectedSnapshotId:head.snapshotId});
 const succeeded=await f.admin('catalog-integrity',command('first-check'));
 assert.equal(succeeded.status,'PASS');assert.equal(succeeded.storageBytesVerified,false);
 assert.equal((await f.admin('catalog-detail')).published.modules,1);
 f.advance(1);
 await f.pool.query("UPDATE p22_stage26.published_media SET sha256=$1",['b'.repeat(64)]);
 const failed=await f.admin('catalog-integrity',command('damaged'));
 assert.equal(failed.status,'FAIL');
 assert.equal((await f.admin('catalog-integrity',command('damaged'))).receiptId,failed.receiptId);
 assert.equal((await f.admin('catalog-integrity',command('again'))).incidentId,failed.incidentId);
 const diagnostics=await f.admin('diagnostics',{limit:50});
 assert.equal(diagnostics.incidents[0].attempts,2);
 assert.ok(!JSON.stringify(diagnostics).includes('private-synthetic-file'));
 await f.admin('incident-ack',{requestId:'seen',incidentId:failed.incidentId,observedAt:diagnostics.incidents[0].observedAt});
 const overview=await f.admin('overview-v1');
 assert.equal(metric(overview,'catalog','lastIntegrityCheck').value,succeeded.checkedAt);
 assert.equal(metric(overview,'catalog','catalogErrors').value,1);
 await f.pool.query("UPDATE p22_stage26.published_media SET sha256=$1",[base.sha256]);
 const rebuild=await f.admin('catalog-rebuild',command('rebuild'));
 assert.equal(rebuild.status,'SQL_FALLBACK_VERIFIED');
 assert.equal(rebuild.snapshotId,head.snapshotId);
 assert.equal(rebuild.projectionQueued,true);
 const resolved=await f.admin('diagnostics',{limit:50});
 assert.equal(resolved.incidents[0].seen,true);
 assert.notEqual(resolved.incidents[0].resolvedAt,null);
 assert.equal((await f.admin('catalog-detail')).head.catalogRevision,1);
 assert.equal(metric(await f.admin('overview-v1'),'catalog','catalogErrors').value,null);
 f.advance(60);
 const unverified=await f.installHead(f.snapshot(2));
 await f.repository.acknowledgePublicHead(2);
 const rejected=await f.admin('catalog-rebuild',{requestId:'unverified',expectedSnapshotId:unverified.snapshotId});
 assert.deepEqual([rejected.status,rejected.projectionQueued,rejected.unverifiedItems],['PARTIAL',false,1]);
 assert.equal((await f.admin('overview-v1')).pendingCatalogProjectionEvents,0);
});

test('008 captures exact SQL records and isolated restore quarantines sessions and IAM',async t=>{
 const f=await setup(t);
 await f.contact({eventId:'one',kind:'HANDOFF',channel:'email',occurredAt:f.clock()*1000});
 const archive=await capturePostgres(f.repository,async()=>{});
 assert.ok(archive.migrations.some(m=>m.id==='008'));
 assert.equal(archive.tables.admin_contact_events.length,1);
 assert.equal(archive.tables.admin_accounts.length,2);
 assert.ok(!JSON.stringify(archive.tables.admin_accounts).includes('@sample.invalid'));
 const target=new PGlite();t.after(()=>target.close());
 const outcome=await restorePostgres(archive,target);
 assert.equal(outcome.rows.admin_contact_events,1);
 assert.deepEqual([outcome.activePrivileges,outcome.activeSessions,outcome.unblockedInstallations],[0,0,0]);
});
