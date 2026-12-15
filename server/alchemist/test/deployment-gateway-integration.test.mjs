import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import * as core from '../../../scripts/alchemist/deployment-gateway.mjs';
import * as ports from '../../../scripts/alchemist/deployment-gateway-ports.mjs';
import {createGatewayControl} from '../coordinator/deploy-gateway-control.mjs';
import {createGas7EffectState} from '../coordinator/gas7-effect-protocol.mjs';
import {createGas7PrivateBindings,deriveGas7Provisioning} from '../coordinator/mvp-private-bindings.mjs';
async function integrationCases(api,hash){
 const assert=(x,m='assertion')=>{if(!x)throw Error(m)},equal=(a,b)=>assert(JSON.stringify(a)===JSON.stringify(b),'not equal');
 const reject=async(fn,code)=>{let e;try{await fn()}catch(x){e=x}assert(e&&(!code||e.message===code),'expected '+code+' got '+e?.message)};
 const canon=v=>Array.isArray(v)?'['+v.map(canon).join(',')+']':v&&typeof v==='object'?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canon(v[k])).join(',')+'}':JSON.stringify(v);
 const digest=v=>hash(canon(v)),uuid=n=>'00000000-0000-7000-8000-'+String(n).padStart(12,'0'),h=n=>String(n).repeat(64),g=n=>String(n).repeat(40);
 async function fixture({missingProof=false,missingPreflight=false,loseReceipt=false,wrongDatabase=false,backupMode='disabled',missingAuthKey=false,badMedia=false,missingDeferredMarker=false,partialConfig=false,wrongProtectedDigest=false,wrongOwnerDigest=false,staleConfig=false,wrongVisibleUrl=false,wrongConfigScope=false,changeBeforePromotion=false,failClaimOnce=false}={}){
  const owner='fixture-owner',uid='fixture-owner-uid',source=g(2),app=g(3),commit=g(1),scope='fixture-scope',epoch='fixture-epoch',targetRef='protocol22-staging',now=1000;
  const provider={projectId:'01a21334-6ca1-7504-b994-a3b2a35445d4',environmentId:'01a21334-6ca0-760d-ad58-0ae8114257f7',serviceId:'01a21334-6ca1-752c-ad19-2ace271bde70',sourceId:uuid(4),gitUrl:'https://github.com/luxhypnomaster/sulfi-hypnotherapy',rootDirectory:'.',sourceRef:'refs/heads/deploy/task26-hobby-context',origin:'https://protocol22-staging-protokol22.onreza.app'};
  const previous={deploymentId:uuid(5),releaseId:uuid(6),generation:'98',commitSha:g(4)};
  const authority={documentId:'1CoUcj9w8ckWN7CvphAKUH0Zi-PTUhk7G7zoyQuH0jN4',parentId:'0ABrLaZRM6rT6Uk9PVA',ownerPermissionId:'owner-acl',readerPermissionId:'reader-acl',scope,epoch,ownerSubject:owner};
  const profile={mode:'MVP_MANUAL',authority,googleAudience:'fixture-web.apps.googleusercontent.com',targetRef,r1Environment:'fixture-r1',r1Audience:'fixture-audience',serverId:'fixture-server',environment:'fixture-env',environmentId:provider.environmentId,effectMachineSubject:'fixture-workload',effectMachineAudience:'fixture-workload-audience',provider:{projectId:provider.projectId,environmentId:provider.environmentId,serviceId:provider.serviceId,sourceId:provider.sourceId,branch:'deploy/task26-hobby-context',sourceRef:provider.sourceRef,gitUrl:provider.gitUrl,rootDirectory:provider.rootDirectory,approvedCommitSha:commit,recoveryReleaseId:null,recoveryDeploymentId:null,recoveryCommitSha:null,recoveryDigestAlgorithm:null,recoveryDigest:null}};
  const reader='nrz_'+'X'.repeat(32),provisioning={ownerUid:uid,genesisOperationId:'genesis',verificationRef:'fixture-verified',profile,providerRead:{projectId:provider.projectId,environmentId:provider.environmentId,permissions:['deployments.read','projects.read'],credentialSha256:hash(reader),evidenceRef:'reader-proof',validUntil:10000},providerWrite:null};
  const config={fullSourceVerified:true,ownerSubject:owner,ownerEmail:'fixture@example.test',ciAudience:'fixture-ci.apps.googleusercontent.com',androidWebAudience:profile.googleAudience,projectFolderId:'fixture-folder',sourceSha:source,gas7ProvisioningDigest:hash(JSON.stringify(provisioning))};
  const derived=api.deriveGas7Provisioning(provisioning,config,source),current={record:derived.record,digest:hash(JSON.stringify(derived.record))};
  const map=new Map([['gas7.mvp.profile.v1',JSON.stringify(derived.profile)],['gas7.mvp.provisioned.'+source,config.gas7ProvisioningDigest],['ALCHEMIST_OWNER_SUB',owner],['ALCHEMIST_GOOGLE_WEB_CLIENT_ID',profile.googleAudience],['gas7.mvp.provider.read.v1',reader]]);
  let lost=false,activated=false,promoted=false,ref=previous.commitSha,puts=0,patches=0,claims=0,finishes=0,claimRequests=0;
  const storePort={get:k=>map.get(k)??null,set(k,v){if(loseReceipt&&!lost&&k==='gas7.mvp.gateway.v1'&&JSON.parse(v).receipt){lost=true;throw Error('SECRET_DO_NOT_LOG')}map.set(k,v)},sha256:hash};
  const b=api.createGas7PrivateBindings({storePort,ScriptApp:{getScriptId:()=> '1810esAOGDfsUf6EYdT9y7uY5_v0dzBmb5YSfwPZkxtZJsKw_ByEre0Vc'},Drive:{Files:{get(){throw Error('ARCHIVE_NOT_ALLOWED')}}},sourceSha:source,verifyMachineIdentity:(credential,s,a)=>credential==='fixture-owner-token'&&s===owner&&a===config.ciAudience?owner:null,initialConfig:config,primitives:{verifyKey:()=>false},clock:()=>now});
  const effect=api.createGas7EffectState({storePort,scope,epoch,targetRef});effect.initialize();
  const x={version:1,database:'fixture-db',scope,epoch,audience:profile.r1Audience,endpoint:'https://script.google.com/macros/s/test/exec',targetRef,readerSubject:'fixture-reader',machineSubject:profile.effectMachineSubject,machineAudience:profile.effectMachineAudience,buildPolicy:{revision:1,builds:[]},ratePolicies:{},javaPath:'/app/vendor/iam-attestation/jre/bin/java',classpath:'/app/vendor/iam-attestation/lib/*'};
  const material={version:1,server:'P22',mode:'FIRST_INSTALL',operationId:uuid(1),targetRef,scope,epoch,sourceSha:commit,runtimeSha:source,appSha:app,authorityDigest:current.digest,identityDigest:digest({uid,subject:owner}),profileDigest:digest(x),auto:true,previous,deliveryMode:'GREENFIELD_AUTO',releaseRef:provider.sourceRef,database:x.database,startupOperationId:'fixture-startup',drainEvidenceRef:'drain-proof',deliveryEvidenceRef:'delivery-proof',promotionEvidenceRef:'promote-proof',cutoverEvidenceRef:'cutover-proof',installationAuthorizationRef:'isolated-proof',validUntil:9000,backupDigest:null};
  const p={...material,planDigest:digest(material)};
  const delivery={operationId:uuid(7),deploymentId:uuid(8),releaseId:uuid(9),generation:'99',commitSha:commit};
  function inspectDelivery(id,sha){if(!promoted)return {serving:{converged:true,deploymentId:previous.deploymentId,observedReleaseId:previous.releaseId,desiredReleaseId:previous.releaseId,generation:previous.generation,operationId:uuid(10)},deployment:null};
   if(id!==null)assert(id===delivery.deploymentId&&sha===commit,'wrong provider lookup');
   return {serving:{converged:true,deploymentId:delivery.deploymentId,observedReleaseId:delivery.releaseId,desiredReleaseId:delivery.releaseId,generation:delivery.generation,operationId:delivery.operationId},deployment:{status:'LIVE',commitSha:commit}};
  }
  function confirmServing(v,d){const s=v.serving;return s.converged&&s.deploymentId===d.deploymentId&&s.observedReleaseId===d.releaseId&&s.desiredReleaseId===d.releaseId&&s.generation===d.generation&&v.deployment?.status==='LIVE'&&v.deployment.commitSha===d.commitSha&&(!d.operationId||s.operationId===d.operationId)}
  function validatePrevious(a){assert(!promoted&&JSON.stringify(a.previous)===JSON.stringify(previous),'provider no longer previous')}
  const ctl=api.createGatewayControl({storePort,profile,sourceSha:source,authorizeOwner:b.authorizeGatewayOwner,validateAdmission:b.validateGatewayAdmission,validatePrevious,inspectDelivery,confirmServing,effect,retireAdmission:b.retireNativePreparation,clock:()=>now});
  function activate(){
   if(activated||!ctl.activationAllowed(p.operationId))return;activated=true;
   // Actual effect state advances past DEPLOY and startupLast is cleared.
   const c=effect.claim(current,{operationId:'activate-fixture',kind:'P22',principal:profile.effectMachineSubject,binding:'control:greenfield'});effect.finish(current,c,{outcome:'SETTLED',receiptId:'activated-fixture'});
   // Simulate an authorized later registry advance before ordinary traffic.
   current.record={...current.record,sequence:2,previous:current.digest,operationId:'later-registry',authority:{...current.record.authority,securityRevision:'1',accounts:[...current.record.authority.accounts,{uid:'later-client',role:'CLIENT'}]}};
   current.digest=hash(JSON.stringify(current.record));
   effect.claim(current,{operationId:'normal-fixture',kind:'P22',principal:profile.effectMachineSubject,binding:'normal-plane'});
  }
  function dispatch(r){
   assert(r.credential==='fixture-owner-token','wrong credential');
   const q=r.parameters;
   if(r.operation.startsWith('gas7.gateway')){
    const out=ctl.dispatch(r.operation,q,current,r.credential);
    if(out.state==='INSTALLED'&&!activated)activate();
    return out;
   }
   if(r.operation==='gas7.effectClaim'){
    claimRequests++;if(failClaimOnce&&claimRequests===1)throw Error('GAS7_OPERATION_UNAVAILABLE');
    const a=b.authorizeDeploy({credential:r.credential,current,operationId:q.operationId,binding:q.binding,phase:'CLAIM'});validatePrevious(a);claims++;
    return effect.claim(current,{operationId:p.operationId,kind:'DEPLOY',principal:owner,binding:'deploy:'+commit});
   }
   if(r.operation==='gas7.effectStatus'){
    const st=effect.read(),c=st.active?.operationId===q.operationId?st.active:st.last?.claim?.operationId===q.operationId?st.last.claim:null;
    assert(c,'effect no longer retained');b.authorizeDeploy({credential:r.credential,current,operationId:c.operationId,binding:c.binding,phase:'STATUS'});return {claim:c,state:st.last?.claim?.operationId===q.operationId?'SETTLED':'ACTIVE',receipt:st.last?.claim?.operationId===q.operationId?st.last:null};
   }
   if(r.operation==='gas7.effectFinish'){
    const c=q.claim,a=b.authorizeDeploy({credential:r.credential,current,operationId:c.operationId,binding:c.binding,phase:'FINISH'}),s=b.readDeploySettlement(a,{outcome:q.outcome,receiptId:q.receiptId});
    assert(confirmServing(inspectDelivery(s.delivery.deploymentId,s.delivery.commitSha),s.delivery));b.markGreenfieldDelivery(a,effect.read().startupLast);finishes++;
    const t=effect.finish(current,c,{outcome:q.outcome,receiptId:q.receiptId});ctl.persistReceipt(t);b.retireNativePreparation(c.operationId);activate();return t;
   }throw Error('unexpected gas operation');
  }
  const gas7Broker={endpoint:x.endpoint,ownerToken:async()=> 'fixture-owner-token',request:async(_url,options)=>{
   let body;try{body={ok:true,status:200,result:dispatch(JSON.parse(options.body))}}catch(e){body={ok:false,status:409,error:{code:(/^GATEWAY_[A-Z_]+$/.test(e.message)||e.message==='COMMON_EFFECT_BUSY')?e.message:'GAS7_OPERATION_UNAVAILABLE'}}}
   return {status:200,headers:{get:()=> 'application/json'},json:async()=>body};
  }};
  const gas7=api.createGas7Broker(gas7Broker),url='postgresql://fixture:SECRET_DO_NOT_LOG@fixture.invalid/fixture-db';
  const db={databaseId:uuid(11),attachmentId:uuid(12),providerBranchId:'fixture-branch',connectionMode:'direct',uriDigest:digest(url)};
  const rows=new Map(),protectedValues=new Map(),add=(k,v,isSecret=false,note=null)=>{if(isSecret)protectedValues.set(k,v);rows.set(k,{id:'fixture-'+k,key:k,value:isSecret?null:v,isSecret,environmentId:provider.environmentId,inherited:false,updatedAt:'fixture-time',note})};
  for(const [k,v] of Object.entries({P22_ENVIRONMENT:'staging',P22_IAM_R1:'enabled',P22_BACKUP:backupMode,P22_GOOGLE_WEB_AUDIENCE:badMedia?'foreign-web':profile.googleAudience,P22_DRIVE_CLIENT_ID:'48133443133-fixture.apps.googleusercontent.com',P22_DRIVE_PROBE_FOLDER_ID:'fixture-media'}))add(k,v);
  for(const k of ['P22_GAS7_READER_CREDENTIAL_JSON','P22_GAS7_WORKLOAD_CREDENTIAL_JSON','P22_GOOGLE_OWNER_SUBJECTS','P22_IAM_R1_SESSION_KEY','P22_IAM_R1_RATE_KEY','P22_DRIVE_VAULT_KEY','P22_DRIVE_CLIENT_SECRET'])if(!missingAuthKey||k!=='P22_IAM_R1_SESSION_KEY')add(k,'secret',true);
  add('P22_MVP_PROFILE_JSON',JSON.stringify(x));add('P22_GREENFIELD_COMMIT_SHA',p.sourceSha);if(!partialConfig)add('P22_GREENFIELD_FIRST_START',p.startupOperationId);add('P22_STAGE26_DATABASE_URL',wrongProtectedDigest?'postgresql://fixture:WRONG@fixture.invalid/fixture-db':url,true,'not-a-value-proof');protectedValues.set('P22_GOOGLE_OWNER_SUBJECTS',JSON.stringify(wrongOwnerDigest?['foreign']:[owner]));if(wrongVisibleUrl)rows.get('P22_STAGE26_DATABASE_URL').value='postgresql://fixture:WRONG@fixture.invalid/fixture-db';if(wrongConfigScope)rows.get('P22_STAGE26_DATABASE_URL').inherited=true;
  const cctx={productId:provider.projectId,serviceId:provider.serviceId,sourceId:provider.sourceId,workspaceBindingGeneration:'1',environment:{productId:provider.projectId,productEnvironmentId:provider.environmentId,workspaceBindingGeneration:'1'}};
  const providerRequest=async(method,path,body)=>{
   if(method==='PUT'){puts++;throw Error('CI_CONFIG_WRITE_FORBIDDEN')}
   if(path.endsWith('/serving'))return {environmentId:provider.environmentId,desired:{generation:promoted?delivery.generation:previous.generation,activeEverywhere:true,releaseId:promoted?delivery.releaseId:previous.releaseId},observed:{known:true,releaseId:promoted?delivery.releaseId:previous.releaseId,deploymentId:promoted?delivery.deploymentId:previous.deploymentId}};
   if(path==='/v1/deployments/'+delivery.deploymentId)return {id:delivery.deploymentId,projectId:provider.projectId,environmentId:provider.environmentId,serviceId:provider.serviceId,isPreview:false,status:'LIVE',commitSha:commit};
   if(path.endsWith('/services'))return {services:[{...provider,sourceType:'GIT',deletionRequestedAt:null}]};
   if(path.includes('/config?'))return {context:cctx,effective:[...rows.values()],variables:[...rows.values()]};
   if(path.endsWith('/connection'))return {db_name:x.database,connection_targets:{direct:{connection_uri:url,mode:'direct'}}};
   if(path.includes('/kaiki/databases/'))return {id:db.databaseId,status:'ACTIVE',dbName:x.database,projectAttachments:[{id:db.attachmentId,managedDatabaseId:db.databaseId,projectId:provider.projectId,serviceId:wrongDatabase?uuid(99):provider.serviceId,productEnvironmentId:provider.environmentId,providerBranchId:db.providerBranchId}]};
   throw Error('unexpected provider path');
  };
  const gitRequest=async(method,path,body)=>{
   if(method==='PATCH'){assert(body.force===false&&body.sha===commit&&ref===previous.commitSha);patches++;ref=commit;promoted=true;
    const parent=effect.read().active;b.admitStartupClaim(current,parent,p.startupOperationId);
    const child=effect.claim(current,{operationId:p.startupOperationId,kind:'P22',principal:profile.effectMachineSubject,binding:'startup'});effect.finish(current,child,{outcome:'SETTLED',receiptId:p.startupOperationId});return {};
   }
   if(path.includes('/compare/')){if(changeBeforePromotion)rows.get('P22_STAGE26_DATABASE_URL').updatedAt='changed-before-promotion';return {status:'ahead',ahead_by:2,behind_by:0,merge_base_commit:{sha:previous.commitSha}}}
   return {ref:p.releaseRef,object:{sha:ref}};
  };
  const approval={plan:p,profile:x,provider,databaseBinding:db,gas7Broker,ownerSubject:owner,googleWebAudience:profile.googleAudience,configurationQualification:null};
  const evidence={kind:'OWNER_CUSTODY_P22_PREFLIGHT_V1',planDigest:p.planDigest,provider,previous,databaseBinding:db,drainEvidenceRef:p.drainEvidenceRef,promotionEvidenceRef:p.promotionEvidenceRef,cutoverEvidenceRef:p.cutoverEvidenceRef,deliveryEvidenceRef:p.deliveryEvidenceRef,installationAuthorizationRef:p.installationAuthorizationRef,priorWriterFenced:true,isolatedDatabaseAuthorized:true,exclusiveServingWriter:true,nativeAutoRetained:true,observedAt:now,validUntil:8000};
  approval.preflightQualification=missingPreflight?null:{version:1,evidence,evidenceDigest:digest(evidence)};
  const port=api.createOnrezaGatewayPorts({approval,request:providerRequest,protectedStatus:async()=>({}),digest,clock:()=>now});
  if(!missingProof){const qualification={kind:'PROVIDER_QUALIFIED_CONFIG_STAGING_V2',evidenceRef:'fixture-qualification',planDigest:p.planDigest,provider,previous,snapshotDigest:await port.snapshotDigest(),verifiedDatabaseUriDigest:digest(protectedValues.get('P22_STAGE26_DATABASE_URL')),verifiedOwnerSubjectsDigest:digest(JSON.parse(protectedValues.get('P22_GOOGLE_OWNER_SUBJECTS'))),observedAt:now,validUntil:8000,semantics:['EXCLUSIVE_CONFIG_WRITER','SCOPED_STAGED_CONFIG','NO_INDEPENDENT_AUTO','PROTECTED_VALUE_READBACK']};approval.configurationQualification={...qualification,evidenceDigest:digest(qualification)}}
  if(staleConfig)rows.get('P22_STAGE26_DATABASE_URL').updatedAt='changed-after-readback';
  const run=(holder='123',resumeHolder=null,recoverClaim=false)=>api.createProtectedRunner({approval,holder,gas7,github:{request:gitRequest},providerRequest,readyRequest:async()=>activated?{status:200,body:{status:'ready',...(missingDeferredMarker?{}:{backup:'DEFERRED'})}}:{status:503,body:{status:'not_ready'}},digest,runP22FirstInstall:api.runP22FirstInstall,clock:()=>now,readAttempts:3,wait:async()=>{},resumeHolder,recoverClaim}).run();
  return {run,map,counts:()=>({puts,patches,claims,finishes}),claimRequests:()=>claimRequests,ctl,current,effect,p,x,approval,lost:()=>lost,activated:()=>activated};
 }
 const tests=[],test=(name,fn)=>tests.push({name,fn});
 test('real composed runner, private GAS7 bindings and actual effect state; repeat after nonvirgin registry',async()=>{
  const f=await fixture();equal((await f.run()).state,'READY');assert(f.activated()&&f.current.record.sequence===2);equal(f.effect.read().last.claim.operationId,'activate-fixture');equal(f.effect.read().startupLast,null);
  equal((await f.run('124')).state,'READY');equal(f.counts(),{puts:0,patches:1,claims:1,finishes:1});
  assert(!f.map.get('gas7.mvp.gateway.v1').includes('SECRET_DO_NOT_LOG'));
 });
 test('same-plan controlled recovery through unchanged GAS7 journal and atomic effect',async()=>{
  const f=await fixture({failClaimOnce:true});await reject(()=>f.run(),'GAS7_OPERATION_UNAVAILABLE');
  const before=JSON.parse(f.map.get('gas7.mvp.gateway.v1'));equal(before.journal.stages.CLAIM,'ATTEMPTED');equal(f.effect.read().active,null);
  await reject(()=>f.run('124'),'GATEWAY_CLAIM_UNSETTLED');equal(f.claimRequests(),1);
  equal((await f.run('125','124',true)).state,'READY');equal(f.claimRequests(),2);equal(f.counts(),{puts:0,patches:1,claims:1,finishes:1});
  equal((await f.run('126')).state,'READY');equal(f.claimRequests(),2);
 });
 test('same operation already finished FAIL is never claimed again by recovery',async()=>{
  const f=await fixture({failClaimOnce:true});await reject(()=>f.run(),'GAS7_OPERATION_UNAVAILABLE');
  const p=f.p,c=f.effect.claim(f.current,{operationId:p.operationId,kind:'DEPLOY',principal:f.current.record.authority.accounts[0].subject,binding:'deploy:'+p.sourceSha});
  f.effect.finish(f.current,c,{outcome:'FAIL',receiptId:'fixture-terminal-fail'});
  await reject(()=>f.run('124','123',true),'COMMON_EFFECT_BUSY');
  equal(f.effect.read().active,null);equal(f.effect.read().last.claim.operationId,p.operationId);equal(f.effect.read().last.outcome,'FAIL');
  equal(f.counts().patches,0);equal(JSON.parse(f.map.get('gas7.mvp.gateway.v1')).journal.stages.CLAIM,'ATTEMPTED');
 });
 test('lost receipt write after DEPLOY finish recovered from exact last and installed marker before activation',async()=>{
  const f=await fixture({loseReceipt:true});equal((await f.run()).state,'READY');assert(f.lost()&&f.activated());equal((await f.run('124')).state,'READY');equal(f.counts(),{puts:0,patches:1,claims:1,finishes:1});
 });
 test('no provider staging qualification: stop before ATTEMPTED and no config write',async()=>{
  const f=await fixture({missingProof:true});await reject(()=>f.run(),'GATEWAY_CONFIG_STAGING_EVIDENCE_REQUIRED');equal(f.counts(),{puts:0,patches:0,claims:0,finishes:0});equal(JSON.parse(f.map.get('gas7.mvp.gateway.v1')).journal,null);
 });
 test('missing preflight evidence: no config, claim or promotion',async()=>{
  const f=await fixture({missingPreflight:true});await reject(()=>f.run(),'GATEWAY_PROTECTED_PREFLIGHT_EVIDENCE_REQUIRED');equal(f.counts(),{puts:0,patches:0,claims:0,finishes:0});
 });
 test('wrong actual database attachment is rejected before mutation',async()=>{
  const f=await fixture({wrongDatabase:true});await reject(()=>f.run(),'GATEWAY_DATABASE_ATTACHMENT_CONFLICT');equal(f.counts(),{puts:0,patches:0,claims:0,finishes:0});
 });
 test('stage1 rejects enabled backup, missing auth key or foreign web audience before any write',async()=>{
  for(const [opts,code] of [[{backupMode:'enabled'},'GATEWAY_EXISTING_ENV_REQUIRED'],[{missingAuthKey:true},'GATEWAY_EXISTING_CUSTODY_REQUIRED'],[{badMedia:true},'GATEWAY_EXISTING_MEDIA_CONFIG_REQUIRED']]){
   const f=await fixture({...opts,missingProof:true});await reject(()=>f.run(),code);equal(f.counts(),{puts:0,patches:0,claims:0,finishes:0});
  }
 });
 test('incomplete staged config, stale snapshot, wrong actual secret, owner or scope never promote',async()=>{
  for(const [opts,code] of [[{partialConfig:true},'GATEWAY_CONFIG_NOT_PREPARED'],[{wrongProtectedDigest:true},'GATEWAY_CONFIG_STAGING_EVIDENCE_REQUIRED'],[{wrongOwnerDigest:true},'GATEWAY_OWNER_ENV_CONFLICT'],[{staleConfig:true},'GATEWAY_CONFIG_SNAPSHOT_CONFLICT'],[{wrongVisibleUrl:true},'GATEWAY_DATABASE_CONNECTION_CONFLICT'],[{wrongConfigScope:true},'GATEWAY_CONFIG_SCOPE_CONFLICT']]){
   const f=await fixture(opts);await reject(()=>f.run(),code);equal(f.counts(),{puts:0,patches:0,claims:0,finishes:0});
  }
 });
 test('change after claim and comparison stops promotion without replay',async()=>{const f=await fixture({changeBeforePromotion:true});await reject(()=>f.run());equal(f.counts(),{puts:0,patches:0,claims:1,finishes:0});});
 test('ready response must explicitly confirm backup is deferred',async()=>{
  const f=await fixture({missingDeferredMarker:true});await reject(()=>f.run(),'GATEWAY_READINESS_UNCONFIRMED');equal(f.counts(),{puts:0,patches:1,claims:1,finishes:1});
 });
 test('actual CI OWNER binding denies wrong token and plan digest',async()=>{
  const f=await fixture(),q={targetRef:f.p.targetRef,plan:f.p,profile:f.x,holder:'123',resumeHolder:null};
  await reject(()=>f.ctl.dispatch('gas7.gatewayOpen',q,f.current,'wrong-token'),'DEPLOY_IDENTITY_DENIED');
  await reject(()=>f.ctl.dispatch('gas7.gatewayOpen',{...q,plan:{...q.plan,sourceSha:g(9)}},f.current,'fixture-owner-token'),'GATEWAY_PLAN_DIGEST_CONFLICT');
  assert(!f.map.has('gas7.mvp.gateway.v1'));
 });
 test('durable target lease rejects another run without approved resume',async()=>{
  const f=await fixture(),q={targetRef:f.p.targetRef,plan:f.p,profile:f.x,holder:'123',resumeHolder:null};
  f.ctl.dispatch('gas7.gatewayOpen',q,f.current,'fixture-owner-token');await reject(()=>f.ctl.dispatch('gas7.gatewayOpen',{...q,holder:'124'},f.current,'fixture-owner-token'),'GATEWAY_LEASE_BUSY');
  f.ctl.dispatch('gas7.gatewayClose',{targetRef:f.p.targetRef,planDigest:f.p.planDigest,holder:'123'},f.current,'fixture-owner-token');
  equal(f.ctl.dispatch('gas7.gatewayOpen',{...q,holder:'124'},f.current,'fixture-owner-token').state,'OPEN');
 });
 const out=[];for(const t of tests){try{await t.fn();out.push({name:t.name,pass:true})}catch(e){out.push({name:t.name,pass:false,error:e.message})}}return out;
}
test('DEPLOY-GATEWAY-01 protected integration',async t=>{const api={...core,...ports,createGatewayControl,createGas7EffectState,createGas7PrivateBindings,deriveGas7Provisioning};for(const r of await integrationCases(api,s=>createHash('sha256').update(s).digest('hex')))await t.test(r.name,()=>assert.ok(r.pass,r.error));});
