import test from 'node:test';
import assert from 'node:assert/strict';
import * as api from '../../../scripts/alchemist/p22-preflight.mjs';
async function preflightCases(api){
 const assert=(x,m='assertion')=>{if(!x)throw Error(m)};
 const equal=(a,b)=>assert(JSON.stringify(a)===JSON.stringify(b),'not equal');
 const reject=async(fn,code)=>{let e;try{await fn()}catch(x){e=x}assert(e?.message===code,'expected '+code+' got '+e?.message)};
 const t=api.target,uuid=n=>'00000000-0000-7000-8000-'+String(n).padStart(12,'0'),h=n=>String(n).repeat(64),g=n=>String(n).repeat(40);
 const reader='nrz_'+'A'.repeat(32),config='nrz_'+'B'.repeat(32),marker='PRIVATE_FIXTURE_DO_NOT_EXPORT';
 function fixture({noConfig=false,duplicateToken=false,denyConfig=false,pending=false,changed=false,ambiguousDb=false,foreignDb=false,grantMissing=false,envConflict=false,sourceConflict=false,rootValue='.',sealedRoot='.',noSeal=false,approval=false,badUri=false,googlePartial=false}={}){
  const env={CLASPRC_JSON:marker,GAS7_ONREZA_READER_TOKEN:reader,P22_ONREZA_CONFIG_TOKEN:noConfig?'':duplicateToken?reader:config,GOOGLE_WEB_CLIENT_ID:marker};
  const sourceId=uuid(1),workspaceId=uuid(2),dbId=uuid(3),attachmentId=uuid(4);
  const a={id:attachmentId,managedDatabaseId:dbId,projectId:t.projectId,serviceId:foreignDb?uuid(99):t.serviceId,productEnvironmentId:t.environmentId,providerBranchId:'fixture-branch'};
  const db={id:dbId,status:'ACTIVE',dbName:'fixture-db',projectAttachments:[a]};
  const uri='postgresql://fixture:'+marker+'@fixture.invalid/fixture-db';
  if(approval)env.GAS7_GATEWAY_APPROVAL=JSON.stringify({databaseBinding:{databaseId:dbId,attachmentId,providerBranchId:a.providerBranchId,connectionMode:'direct',uriDigest:h(2)},plan:{database:'fixture-db',operationId:marker},profile:{},provider:{sourceId}});
  const serving={environmentId:t.environmentId,desired:{generation:t.previous.generation,operationId:uuid(8),releaseId:t.previous.releaseId,phase:'LIVE',activeEverywhere:true},observed:{releaseId:t.previous.releaseId,deploymentId:t.previous.deploymentId,known:true}};
  const old={id:t.previous.deploymentId,projectId:t.projectId,environmentId:t.environmentId,serviceId:t.serviceId,isPreview:false,commitSha:t.previous.commitSha,isActive:true,status:'LIVE'};
  const busy={...old,id:uuid(9),commitSha:g(9),status:'BUILDING',isActive:false};
  const c={productId:t.projectId,serviceId:t.serviceId,sourceId,workspaceBindingGeneration:'1',environment:{productId:t.projectId,productEnvironmentId:t.environmentId,workspaceBindingGeneration:'1'}};
  const rows=[];
  const add=(key,value,isSecret=false)=>rows.push({key,value,isSecret,environmentId:t.environmentId,inherited:false,note:marker});
  add('P22_ENVIRONMENT','staging');add('P22_IAM_R1','enabled');add('P22_BACKUP','disabled');add('P22_DRIVE_PROBE_FOLDER_ID','fixture-media');add('P22_DRIVE_CLIENT_ID','48133443133-fixture.apps.googleusercontent.com');add('P22_GOOGLE_WEB_AUDIENCE','fixture-web.apps.googleusercontent.com');
  for(const k of ['P22_GAS7_READER_CREDENTIAL_JSON','P22_GAS7_WORKLOAD_CREDENTIAL_JSON','P22_IAM_R1_SESSION_KEY','P22_IAM_R1_RATE_KEY','P22_DRIVE_VAULT_KEY','P22_DRIVE_CLIENT_SECRET'])add(k,null,true);
  add('P22_GOOGLE_OWNER_SUBJECTS',JSON.stringify([marker]));
  if(envConflict)add('P22_GREENFIELD_COMMIT_SHA',g(9));
  add('P22_STAGE26_DATABASE_URL',null,true);
  const calls=[];let reads=0;
  async function fetcher(url,options){
   calls.push({url,method:options.method,hasBody:Object.hasOwn(options,'body')});
   assert(options.method==='GET'&&!Object.hasOwn(options,'body')&&options.redirect==='error','unexpected mutation');
   const path=url.slice('https://api.onreza.ru'.length),key=options.headers['X-API-Key'];
   if(denyConfig&&key===config)return {status:403,text:async()=>marker};
   let value;
   if(path.endsWith('/services'))value={services:[{serviceId:t.serviceId,sourceId,sourceType:'GIT',sourceRef:t.branch,gitUrl:t.gitUrl,rootDirectory:sourceConflict?'foreign':rootValue,deletionRequestedAt:null}]};
   else if(path.includes('?serviceId='))value={id:t.projectId,workspaceId,autoDeployEnabled:true};
   else if(path==='/v1/workspaces/?limit=100')value={hasMore:false,workspaces:[{id:workspaceId,permissions:grantMissing?['projects.read','deployments.read','env.read']:['projects.read','deployments.read','env.read',...(key===config?['env.write']:[])]}]};
   else if(path.endsWith('/serving')){reads++;value=changed&&reads%2===0?{...serving,desired:{...serving.desired,generation:'99'}}:serving}
   else if(path.endsWith('/releases'))value={releases:[{releaseId:t.previous.releaseId,deploymentId:old.id,contentDigest:{algorithm:'SHA256',value:h(1)}}]};
   else if(path.includes('/deployments/project/'))value={total:pending?2:1,deployments:pending?[old,busy]:[old]};
   else if(path==='/v1/deployments/'+old.id)value=old;
   else if(path==='/v1/deployments/'+busy.id)value=busy;
   else if(path.includes('/config?'))value={context:c,effective:rows,variables:rows};
   else if(path.includes('/kaiki/databases/?'))value={data:[db,...(ambiguousDb?[{...db,id:uuid(10),projectAttachments:[{...a,id:uuid(11),managedDatabaseId:uuid(10)}]}]:[])]};
   else if(path==='/v1/kaiki/databases/'+dbId)value=db;
   else if(path.endsWith('/connection'))value={db_name:db.dbName,connection_targets:{direct:{mode:'direct',connection_uri:badUri?'https://fixture.invalid/fixture-db':uri}},password:marker};
   else throw Error('unexpected path '+path);
   return {status:200,text:async()=>JSON.stringify(value)};
  }
  const read=api.createReadTransport({fetcher,credentials:{reader:env.GAS7_ONREZA_READER_TOKEN,config:env.P22_ONREZA_CONFIG_TOKEN}});
  return {env,calls,run:()=>api.diagnose({env,read,hash:()=>h(2),googleRead:async()=>({owner:'MATCH',ownerSubject:marker,activeRuntime:'V13_MATCH',scriptAcl:googlePartial?'UNAVAILABLE':'MATCH',registry:'MATCH',sealedProvider:noSeal?null:{serviceId:t.serviceId,sourceId,sourceRef:t.branch,gitUrl:t.gitUrl,rootDirectory:sealedRoot}})})};
 }
 const tests=[],test=(name,fn)=>tests.push({name,fn});
 test('full diagnostics without complete approval, no deployment authority',async()=>{const f=fixture(),v=await f.run();equal(v.material.approval,'MISSING');equal(v.checks.reader_previous.state,'PASS');equal(v.checks.config_previous.state,'PASS');equal(v.checks.config_database.connectionIdentity,'MATCH');equal(v.checks.config_database.isolation,'NOT_ATTESTED');equal(v.checks.config_database.sqlConnectivity,'NOT_RUN');equal(v.checks.config_grants.envWrite,true);equal(v.checks.reader_grants.envWrite,false);equal(v.decision,'HOLD');equal(v.checks.config_configuration.required.P22_STAGE26_DATABASE_URL,'MASKED');equal(v.checks.config_configuration.required.P22_MVP_PROFILE_JSON,'MISSING');equal(v.checks.config_configuration.backupConfiguration.status,'DEFERRED_STAGE2');equal(v.checks.config_configuration.existingSecrets.P22_BACKUP_LEDGER_KEY,undefined);equal(v.checks.config_configuration.applicationConfiguration.P22_GOOGLE_WEB_AUDIENCE,'PRESENT');assert(f.calls.every(c=>c.method==='GET'&&!c.hasBody));assert(!JSON.stringify(v).includes(marker)&&!JSON.stringify(v).includes(reader)&&!JSON.stringify(v).includes(config)&&!JSON.stringify(v).includes('fixture-db'));});
 test('reader works independently when distinct config secret absent',async()=>{const f=fixture({noConfig:true}),v=await f.run();equal(v.checks.config_credential.code,'P22_ONREZA_CONFIG_TOKEN_MISSING');equal(v.checks.reader_previous.state,'PASS');equal(v.checks.reader_database.state,'PASS');});
 test('duplicate secret not accepted as distinct',async()=>{const v=await fixture({duplicateToken:true}).run();equal(v.checks.config_credential.code,'DISTINCT_CONFIG_CREDENTIAL_NOT_VERIFIED');});
 test('actual HTTP denial isolated to config credential',async()=>{const v=await fixture({denyConfig:true}).run();equal(v.checks.config_service.code,'HTTP_403');equal(v.checks.reader_service.state,'PASS');assert(!JSON.stringify(v).includes(marker));});
 test('GET success cannot imply env.write',async()=>{const v=await fixture({grantMissing:true}).run();equal(v.checks.config_grants.envWrite,false);equal(v.checks.config_grants.state,'PARTIAL');equal(v.providerSemantics.safeWriteQualification,'NOT_ATTESTED');});
 test('pending delivery is not idle',async()=>{const v=await fixture({pending:true}).run();equal(v.checks.reader_previous.code,'DELIVERY_IN_PROGRESS');});
 test('changed generation invalidates idle snapshot',async()=>{const v=await fixture({changed:true}).run();equal(v.checks.reader_previous.code,'SERVING_CHANGED_DURING_READ');});
 test('wrong source root denies further configuration and database checks',async()=>{const v=await fixture({sourceConflict:true}).run();equal(v.checks.reader_service.code,'SERVICE_ROOT_NOT_REPOSITORY');equal(v.checks.reader_configuration.code,'SOURCE_NOT_VERIFIED');});
 test('foreign attachment or ambiguous attachment never used',async()=>{for(const opts of [{foreignDb:true},{ambiguousDb:true}]){const f=fixture(opts),v=await f.run();equal(v.checks.reader_database.code,opts.foreignDb?'DATABASE_ATTACHMENT_MISSING':'DATABASE_ATTACHMENT_AMBIGUOUS');assert(!f.calls.some(c=>c.url.endsWith('/connection')));}});
 test('malformed connection URI denied without revealing URI',async()=>{const v=await fixture({badUri:true}).run();equal(v.checks.reader_database.code,'DATABASE_CONNECTION_CONFLICT');assert(!JSON.stringify(v).includes('fixture.invalid'));});
 test('present mismatching candidate env value produces conflict, not a write',async()=>{const v=await fixture({envConflict:true}).run();equal(v.checks.config_configuration.required.P22_GREENFIELD_COMMIT_SHA,'VALUE_CONFLICT');equal(v.checks.config_configuration.state,'PARTIAL');});
 test('optional partial approval material compared and never exported',async()=>{const v=await fixture({approval:true}).run();equal(v.material.approval,'PRESENT');equal(v.checks.config_database.approvedBinding,'MATCH');assert(v.material.planMissing.includes('sourceSha'));assert(!JSON.stringify(v).includes(marker));});
 test('Google read access limitation does not block ONREZA diagnostics',async()=>{const v=await fixture({googlePartial:true}).run();equal(v.checks.google.state,'PARTIAL');equal(v.checks.google.protectedFloor,'NOT_ATTESTED');equal(v.checks.reader_previous.state,'PASS');});
 test('arbitrary provider URL, query and mutation paths denied before network',async()=>{let n=0;const r=api.createReadTransport({fetcher:async()=>{n++},credentials:{reader}});for(const path of ['https://evil.invalid','/v1/deployments/set','/v1/environments/'+t.environmentId+'/actions/activate-release','/v1/projects/foreign/services','/v1/kaiki/databases/'+uuid(3)+'/reset','/v1/workspaces/?limit=200'])await reject(()=>r('reader',path),'PATH_DENIED');equal(n,0);});
 test('rate limit bounded and raw body never returned on error',async()=>{let n=0;const r=api.createReadTransport({fetcher:async()=>{n++;return {status:429,text:async()=>marker}},credentials:{reader}});await reject(()=>r('reader','/v1/workspaces/?limit=100'),'HTTP_429');equal(n,3);});
 test('literal root binding is checked exactly, parent and foreign paths denied',async()=>{for(const root of ['.','','./']){const v=await fixture({rootValue:root,sealedRoot:root}).run();equal(v.checks.reader_service.state,'PASS');equal(v.checks.reader_service.sealedBinding,'MATCH');}for(const root of ['..','../','onreza26','/','foo/..','%2e%2e','\\\\']){const v=await fixture({rootValue:root,sealedRoot:root}).run();equal(v.checks.reader_service.code,'SERVICE_ROOT_NOT_REPOSITORY');}const v=await fixture({rootValue:'./',sealedRoot:'.'}).run();equal(v.checks.reader_service.code,'SEALED_PROVIDER_CONFLICT');});
 test('unavailable sealed profile is explicitly partial, not authorization',async()=>{const v=await fixture({noSeal:true}).run();equal(v.checks.reader_service.state,'PARTIAL');equal(v.checks.google.sealedProvider,'UNVERIFIED');equal(v.decision,'HOLD');});
 const out=[];for(const t of tests){try{await t.fn();out.push({name:t.name,pass:true})}catch(e){out.push({name:t.name,pass:false,error:e.message})}}return out;
}
test('P22-PREFLIGHT read-only diagnostics',async t=>{for(const r of await preflightCases(api))await t.test(r.name,()=>assert.ok(r.pass,r.error));});
