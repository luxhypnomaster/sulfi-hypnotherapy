import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createBackupDiagnosticControl} from '../core/backup_diagnostic_control.mjs';
import {verifyBackupDiagnosticCapability,boundedBackupDiagnostic,createBackupDiagnostic} from '../adapters/backup_diagnostic.mjs';
async function diagnosticScenarios(create,check){
 const now=1700000000000;
 const binding='fixture-workspace/fixture-project/fixture-environment/fixture-service/fixture-db/fixture-database/fixture-branch/fixture-endpoint/fixture-attachment';
 const folder='fixture-backups-folder',path='/_staging/ops/backup-storage-diagnostic',token='a'.repeat(43),digest='b'.repeat(64);
 const valid={P22_BACKUP_DIAG:'enabled',P22_ENVIRONMENT:'staging',P22_SERVICE_MODE:'NORMAL',P22_STAGING_SYNTHETIC:'enabled',P22_STAGING_GOOGLE:'disabled',P22_MIGRATION_MODE:'off',P22_BACKUP:'disabled',P22_BACKUP_DIAG_TARGET_BINDING:binding,P22_DRIVE_PROBE_FOLDER_ID:'temp-fixture',P22_DRIVE_CLIENT_ID:'48133443133-test.apps.googleusercontent.com',P22_DRIVE_CLIENT_SECRET:'fixture',P22_DRIVE_VAULT_KEY:'fixture',P22_STAGE26_DATABASE_URL:'fixture',P22_BACKUP_DIAG_AUTH_SHA256:digest,P22_BACKUP_DIAG_UNTIL_MS:String(now+600000),P22_BACKUP_DIAG_RUN_ID:'probe02'};
 let count=0;
 const test=async fn=>{await fn();count++;};
 const fixture=(over={},opts={})=>{
   const env={...valid,...over};let time=now,calls=0;
   const control=create(env,{pins:{binding,folder},clock:()=>time,verifyCapability:(t,d)=>t===token&&d===digest,runBounded:async fn=>fn({aborted:false}),inspect:async p=>{calls++;check(p.folder===folder);p.assertOpen();if(opts.inspect)await opts.inspect(p);},...opts.ports});
   const call=async(method='POST',headers={authorization:'Bearer '+token,'content-length':'0'},url=path)=>control({method,headers,url},(status,body)=>({status,body}));
   return {control,call,env,calls:()=>calls,time:t=>{time=t;}};
 };
 for(const [k,v] of Object.entries({P22_BACKUP_DIAG:'disabled',P22_ENVIRONMENT:'production',P22_SERVICE_MODE:'MAINTENANCE',P22_STAGING_GOOGLE:'enabled',P22_STAGING_SYNTHETIC:'disabled',P22_MIGRATION_MODE:'window',P22_E0_PROFILE:'E0_PREFLIGHT',P22_BACKUP:'enabled',P22_DRIVE_BOOTSTRAP:'enabled',P22_DRIVE_ROTATION_PIN_CAP_SHA256:'x',P22_DRIVE_PROBE_MODE:'private-only',P22_NATIVE_PROBE_MODE:'diagnostic-window',P22_BACKUP_DIAG_TARGET_BINDING:'wrong',P22_BACKUP_PRIVATE_FOLDER_ID:'other-folder',P22_DRIVE_PROBE_FOLDER_ID:folder,P22_DRIVE_CLIENT_ID:'bad',P22_DRIVE_CLIENT_SECRET:'',P22_DRIVE_VAULT_KEY:'',P22_STAGE26_DATABASE_URL:'',P22_BACKUP_DIAG_AUTH_SHA256:'x',P22_BACKUP_DIAG_UNTIL_MS:String(now+1200001),P22_BACKUP_DIAG_RUN_ID:''})){
   await test(()=>check(fixture({[k]:v}).control===null,k));
 }
 await test(()=>check(fixture({P22_BACKUP_DIAG_UNTIL_MS:String(now)}).control===null));
 await test(()=>check(fixture({}, {ports:{pins:null}}).control===null));
 await test(()=>check(fixture({P22_BACKUP_PRIVATE_FOLDER_ID:folder}, {ports:{pins:{binding,folder:'other-folder'}}}).control===null));
 await test(()=>check(fixture({}, {ports:{pins:{binding:'bad',folder}}}).control===null));
 await test(async()=>{const f=fixture();check((await f.call('POST',{})).status===401);check(f.calls()===0);});
 await test(async()=>{const f=fixture();check((await f.call('POST',{authorization:'Bearer '+'z'.repeat(43)})).status===401);check(f.calls()===0);});
 await test(async()=>{const f=fixture();check((await f.call('POST',{authorization:'Bearer '+token,'content-length':'1'})).status===422);check(f.calls()===0);});
 await test(async()=>{const f=fixture();check((await f.call('POST',{authorization:'Bearer '+token,'transfer-encoding':'chunked'})).status===422);check(f.calls()===0);});
 await test(async()=>{const f=fixture();check((await f.call('POST',undefined,path+'?folder=other')).status===404);check(f.calls()===0);});
 await test(async()=>{const f=fixture();check((await f.call('GET')).status===404);check(f.calls()===0);check((await f.call('DELETE')).status===405);});
 await test(async()=>{const f=fixture();f.time(now+600000);check((await f.call()).status===403);check(f.calls()===0);});
 await test(async()=>{const f=fixture();f.env.P22_SERVICE_MODE='DRAINING';check((await f.call()).status===403);check(f.calls()===0);});
 await test(async()=>{const f=fixture();const p=await f.call();check(p.status===200&&p.body.status==='PASS'&&p.body.ownerOnlyVerified);check((await f.call()).status===409);check((await f.call('GET')).body.status==='PASS');check(f.calls()===1);check(!JSON.stringify(p).includes(folder));});
 await test(async()=>{const f=fixture({}, {inspect:async()=>{throw Object.assign(Error('secret-marker'),{code:'DRIVE_FILE_NOT_FOUND'});}});const r=await f.call();check(r.body.status==='BLOCKED'&&r.body.code==='FOLDER_NOT_VISIBLE');check(!JSON.stringify(r).includes('secret-marker'));check(!r.body.ownerOnlyVerified);});
 await test(async()=>{const f=fixture({}, {inspect:async()=>{throw Object.assign(Error('secret-marker'),{code:'SENSITIVE_TOKEN_VALUE'});}});const r=await f.call();check(r.body.code==='DIAGNOSTIC_UNAVAILABLE'&&!JSON.stringify(r).includes('SENSITIVE_TOKEN_VALUE'));});
 await test(async()=>{let go,entered;const hold=new Promise(r=>go=r),start=new Promise(r=>entered=r);const f=fixture({}, {inspect:async()=>{entered();await hold;}});const first=f.call();await start;check((await f.call()).status===409);check((await f.call('GET')).status===202);go();check((await first).body.status==='PASS');check(f.calls()===1);});
 await test(async()=>{const f=fixture({}, {ports:{runBounded:async()=>{throw Object.assign(Error('timeout'),{code:'BACKUP_DIAG_TIMEOUT'});}}});check((await f.call()).body.code==='TIMEOUT');check(f.calls()===0);});
 await test(async()=>{const f=fixture({}, {inspect:async()=>f.time(now+600001)});check((await f.call()).body.code==='WINDOW_CLOSED');});
 return count;
}
test('controlled diagnostic admission, fixed target, redaction and bounded replay',async()=>assert.equal(await diagnosticScenarios(createBackupDiagnosticControl,assert.ok),40));
test('actual capability hash exact comparison',()=>{
 const token='a'.repeat(43),digest=createHash('sha256').update(token).digest('hex');
 assert.equal(verifyBackupDiagnosticCapability(token,digest),true);
 assert.equal(verifyBackupDiagnosticCapability('b'.repeat(43),digest),false);
 assert.equal(verifyBackupDiagnosticCapability(token,'bad'),false);
});
test('bounded response aborts signal and reports timeout',async()=>{
 let signal;
 await assert.rejects(boundedBackupDiagnostic(s=>{signal=s;return new Promise(()=>{});},10),{code:'BACKUP_DIAG_TIMEOUT'});
 assert.equal(signal.aborted,true);
});
test('disabled diagnostic makes no query',()=>{
 assert.equal(createBackupDiagnostic({}, {pool:{query:()=>assert.fail('unexpected query')}}),null);
});

// Integration with the actual vault decryptor and DriveBinaryStore, using
// in-memory SQL/HTTP fixtures and a trusted replacement for OAuth exchange.
// The replacement is a test-only dependency, never selected by a request.
import {driveOAuthVault} from '../adapters/drive_oauth_vault.mjs';
async function adapterFixture({folderStatus=200,shared=false,wrongOwner=false,wrongDatabase=false,credentialFailure=null}={}) {
 const folder='fixture-backups-folder',temp='temp-fixture',clientId='48133443133-test.apps.googleusercontent.com',owner='owner-fixture';
 const key=Buffer.alloc(32,7),refreshToken='synthetic-refresh-fixture';
 let vaultRow;
 // Fixture-only initialization; the diagnostic runtime must never write.
 const fixtureVault=driveOAuthVault({pool:{query:async(sql,values)=>{
  assert.match(sql,/^INSERT INTO p22_stage26.drive_oauth_vault/);
  assert.deepEqual(values.slice(0,3),[clientId,temp,owner]);
  vaultRow={owner_permission_id:owner,encrypted_refresh_token:values[3]};
  return {rowCount:1};
 }},key,clientId,folderId:temp});
 await fixtureVault.save({ownerPermissionId:owner,refreshToken});
 const token='a'.repeat(43),calls=[];
 const env={P22_BACKUP_DIAG:'enabled',P22_ENVIRONMENT:'staging',P22_SERVICE_MODE:'NORMAL',
  P22_STAGING_SYNTHETIC:'enabled',P22_STAGING_GOOGLE:'disabled',P22_MIGRATION_MODE:'off',P22_BACKUP:'disabled',
  P22_BACKUP_DIAG_TARGET_BINDING:'fixture-workspace/fixture-project/fixture-environment/fixture-service/fixture-db/fixture-database/fixture-branch/fixture-endpoint/fixture-attachment',
  P22_DRIVE_PROBE_FOLDER_ID:temp,P22_DRIVE_CLIENT_ID:clientId,P22_DRIVE_CLIENT_SECRET:'fixture-only',P22_DRIVE_VAULT_KEY:key.toString('base64'),
  P22_STAGE26_DATABASE_URL:'postgresql://fixture@localhost/protocol22_staging',
  P22_BACKUP_DIAG_AUTH_SHA256:createHash('sha256').update(token).digest('hex'),
  P22_BACKUP_DIAG_UNTIL_MS:String(Date.now()+60000),P22_BACKUP_DIAG_RUN_ID:'probe02'};
 const control=createBackupDiagnostic(env,{pins:{binding:env.P22_BACKUP_DIAG_TARGET_BINDING,folder},pool:{query:async q=>{
  calls.push('SQL');
  assert.equal(q.query_timeout,5000);
  if(q.text==='SELECT current_database() AS database')return {rows:[{database:wrongDatabase?'wrong':'protocol22_staging'}]};
  assert.equal(q.text,'SELECT owner_permission_id,encrypted_refresh_token FROM p22_stage26.drive_oauth_vault WHERE client_id=$1 AND folder_id=$2');
  assert.deepEqual(q.values,[clientId,temp]);return {rows:[vaultRow]};
 }},credentialForVault:async(vault,config)=>{
  assert.deepEqual(config,{clientId,clientSecret:'fixture-only'});
  assert.deepEqual(await vault.load(),{ownerPermissionId:owner,refreshToken});
  return {ownerPermissionId:owner,accessToken:async()=>{
   calls.push('OAUTH');
   if(credentialFailure)throw Object.assign(Error('private error'),{code:credentialFailure});
   return 'fixture-token-abcdefghijklmnopqrstuvwxyz';
  }};
 },request:async(url,options)=>{
  calls.push('DRIVE_GET');
  const u=new URL(url);
  assert.equal(u.origin,'https://www.googleapis.com');assert.equal(u.pathname,'/drive/v3/files/'+folder);
  assert.deepEqual([...u.searchParams.keys()],['fields']);assert.equal(options.method??'GET','GET');
  assert.equal(options.body,undefined);assert.equal(options.redirect,'manual');
  assert.equal(options.headers.Authorization,'Bearer fixture-token-abcdefghijklmnopqrstuvwxyz');
  return new Response(JSON.stringify({id:folder,trashed:false,shared,mimeType:'application/vnd.google-apps.folder',permissions:[{id:wrongOwner?'other':owner,type:'user',role:'owner'}]}),{status:folderStatus});
 }});
 assert.equal(typeof control,'function');
 const call=(header='Bearer '+token)=>control({url:'/_staging/ops/backup-storage-diagnostic',method:'POST',headers:{authorization:header,'content-length':'0'}},(status,body)=>({status,body}));
 return {call,calls};
}
test('real vault decryptor and folder metadata adapter, strictly read-only simulated IO',async()=>{
 const f=await adapterFixture();const denied=await f.call('Bearer '+'z'.repeat(43));assert.equal(denied.status,401);assert.deepEqual(f.calls,[]);
 const result=await f.call();assert.equal(result.body.status,'PASS');assert.deepEqual(f.calls,['SQL','SQL','OAUTH','DRIVE_GET']);
 for(const marker of ['synthetic-refresh-fixture','fixture-token','owner-fixture','fixture-only','fixture-backups-folder'])assert.equal(JSON.stringify(result).includes(marker),false);
});
test('invisible folder, wrong ACL, wrong database and wrong OAuth scope fail closed',async()=>{
 for(const [options,code,calls] of [
  [{folderStatus:404},'FOLDER_NOT_VISIBLE',['SQL','SQL','OAUTH','DRIVE_GET']],
  [{shared:true},'FOLDER_NOT_PRIVATE_OWNER_ONLY',['SQL','SQL','OAUTH','DRIVE_GET']],
  [{wrongOwner:true},'FOLDER_NOT_PRIVATE_OWNER_ONLY',['SQL','SQL','OAUTH','DRIVE_GET']],
  [{wrongDatabase:true},'DB_TARGET_UNVERIFIED',['SQL']],
  [{credentialFailure:'DRIVE_SCOPE_MISMATCH'},'GRANT_SCOPE_MISMATCH',['SQL','SQL','OAUTH']],
 ]) {
  const f=await adapterFixture(options),result=await f.call();
  assert.equal(result.body.status,'BLOCKED');assert.equal(result.body.code,code);assert.deepEqual(f.calls,calls);
  assert.equal(result.body.ownerOnlyVerified,undefined);assert.equal(JSON.stringify(result).includes('private error'),false);
 }
});
