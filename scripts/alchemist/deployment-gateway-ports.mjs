import {rootDirectory,validateConfigurationQualification} from './p22-execution-material.mjs';
import {protectedGatewayError,createMissingConfiguration} from './deployment-gateway.mjs';
// Trusted runner bindings for existing provider and GAS7 APIs.
export function createOnrezaGatewayPorts({approval,request,protectedStatus,digest,clock=()=>Date.now()}){
 const fail=c=>{throw protectedGatewayError(c)},check=(x,c)=>{if(!x)fail(c)},p=approval.plan,x=approval.profile,b=approval.provider,db=approval.databaseBinding;
 const exact=(v,k)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.hasOwn(v,x));
 const equal=(a,b)=>digest(a)===digest(b),uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v),hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
 const keys=['P22_MVP_PROFILE_JSON','P22_STAGE26_DATABASE_URL','P22_GREENFIELD_COMMIT_SHA','P22_GREENFIELD_FIRST_START'];
 check(exact(b,['projectId','environmentId','serviceId','sourceId','gitUrl','rootDirectory','sourceRef','origin'])&&[b.projectId,b.environmentId,b.serviceId,b.sourceId].every(uuid)&&b.projectId==='01a21334-6ca1-7504-b994-a3b2a35445d4'&&b.environmentId==='01a21334-6ca0-760d-ad58-0ae8114257f7'&&b.serviceId==='01a21334-6ca1-752c-ad19-2ace271bde70'&&['https://github.com/luxhypnomaster/sulfi-hypnotherapy','https://github.com/luxhypnomaster/sulfi-hypnotherapy.git'].includes(b.gitUrl)&&[p.releaseRef,p.releaseRef.slice(11)].includes(b.sourceRef)&&rootDirectory(b.rootDirectory)&&b.origin==='https://protocol22-staging-protokol22.onreza.app','GATEWAY_PROVIDER_PIN_INVALID');
 check(exact(db,['databaseId','attachmentId','providerBranchId','connectionMode','uriDigest'])&&[db.databaseId,db.attachmentId].every(uuid)&&typeof db.providerBranchId==='string'&&/^[A-Za-z0-9_-]{1,180}$/.test(db.providerBranchId)&&db.connectionMode==='direct'&&hex(db.uriDigest),'GATEWAY_DATABASE_BINDING_INVALID');
 const path='/v1/projects/'+b.projectId+'/services/'+b.serviceId+'/config',query=path+'?environmentId='+b.environmentId;
 check(p.server==='P22'&&p.mode==='FIRST_INSTALL','GATEWAY_GREENFIELD_PLAN_INVALID');
 let resolved=null;
 async function service(){
  const v=await request('GET','/v1/projects/'+b.projectId+'/services'),a=v?.services?.filter(s=>s.serviceId===b.serviceId);
  check(a?.length===1&&a[0].sourceType==='GIT'&&a[0].deletionRequestedAt===null&&['sourceId','gitUrl','rootDirectory','sourceRef'].every(k=>a[0][k]===b[k]),'GATEWAY_PROVIDER_SOURCE_CONFLICT');
 }
 function context(v){
  const c=v?.context,e=c?.environment;
  check(c?.productId===b.projectId&&c.serviceId===b.serviceId&&c.sourceId===b.sourceId&&e?.productEnvironmentId===b.environmentId&&e.productId===b.projectId&&typeof c.workspaceBindingGeneration==='string'&&typeof e.workspaceBindingGeneration==='string','GATEWAY_CONFIG_TARGET_CONFLICT');return c;
 }
 async function config(){
  const v=await request('GET',query),c=context(v);
  check(Array.isArray(v.effective)&&Array.isArray(v.variables),'GATEWAY_CONFIG_READ_UNKNOWN');
  const map=new Map();for(const z of v.effective){check(typeof z?.key==='string'&&!map.has(z.key)&&typeof z.isSecret==='boolean','GATEWAY_CONFIG_AMBIGUOUS');map.set(z.key,z)}
  for(const [k,val] of Object.entries({P22_ENVIRONMENT:'staging',P22_IAM_R1:'enabled',P22_BACKUP:'disabled'}))check(map.get(k)?.value===val&&map.get(k).isSecret===false,'GATEWAY_EXISTING_ENV_REQUIRED');
  for(const [k,val] of Object.entries({P22_STAGING_SYNTHETIC:'enabled',P22_STAGING_GOOGLE:'enabled',P22_DRIVE_BOOTSTRAP:'enabled',P22_ADMIN_IAM_WRITES:'enabled',P22_MIGRATION_MODE:'window'}))check(map.get(k)?.value!==val&&(!map.has(k)||map.get(k).isSecret===false),'GATEWAY_LEGACY_ENV_CONFLICT');
  check(!map.get('P22_E0_PROFILE')?.value&&(!map.has('P22_E0_PROFILE')||map.get('P22_E0_PROFILE').isSecret===false),'GATEWAY_LEGACY_ENV_CONFLICT');
  // Presence only; existing host independently validates actual credentials.
  for(const k of ['P22_GAS7_READER_CREDENTIAL_JSON','P22_GAS7_WORKLOAD_CREDENTIAL_JSON','P22_IAM_R1_SESSION_KEY','P22_IAM_R1_RATE_KEY','P22_DRIVE_VAULT_KEY','P22_DRIVE_CLIENT_SECRET'])check(map.has(k)&&map.get(k).isSecret===true,'GATEWAY_EXISTING_CUSTODY_REQUIRED');
  // Drive media is essential to the product; backup-only destinations/keys
  // are intentionally not required or opened in stage 1.
  const textValue=k=>{const z=map.get(k);check(z&&z.isSecret===false&&typeof z.value==='string'&&z.value.length>0,'GATEWAY_EXISTING_MEDIA_CONFIG_REQUIRED');return z.value};
  const webAudience=textValue('P22_GOOGLE_WEB_AUDIENCE'),clientId=textValue('P22_DRIVE_CLIENT_ID');textValue('P22_DRIVE_PROBE_FOLDER_ID');
  check(webAudience===approval.googleWebAudience&&/^48133443133-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(clientId)&&clientId!==webAudience,'GATEWAY_EXISTING_MEDIA_CONFIG_REQUIRED');
  const owners=map.get('P22_GOOGLE_OWNER_SUBJECTS');check(owners!==undefined,'GATEWAY_EXISTING_CUSTODY_REQUIRED');
  if(owners.value!==null){let list;try{list=JSON.parse(owners.value)}catch{fail('GATEWAY_OWNER_ENV_CONFLICT')}
   check(Array.isArray(list)&&list.length===1&&list[0]===approval.ownerSubject,'GATEWAY_OWNER_ENV_CONFLICT');}
  return {c,map};
 }
 function snapshot(c){
  const rows=[...c.map.values()].map(z=>({id:z.id,key:z.key,isSecret:z.isSecret,environmentId:z.environmentId,inherited:z.inherited,updatedAt:z.updatedAt,note:z.note,value:z.isSecret?null:z.value})).sort((a,b)=>a.key.localeCompare(b.key));return digest({context:c.c,rows});
 }
 function stagingProof(c){
  let e;try{e=validateConfigurationQualification(approval,approval.configurationQualification,digest,clock())}catch{fail('GATEWAY_CONFIG_STAGING_EVIDENCE_REQUIRED')}
  check(snapshot(c)===e.snapshotDigest,'GATEWAY_CONFIG_SNAPSHOT_CONFLICT');
  check(e.verifiedOwnerSubjectsDigest===digest([approval.ownerSubject]),'GATEWAY_OWNER_ENV_CONFLICT');return e;
 }
 async function resolveMaterial(){
  if(resolved!==null)return resolved;
  await service();
  const v=await request('GET','/v1/kaiki/databases/'+db.databaseId),a=v?.projectAttachments?.filter(t=>t.id===db.attachmentId);
  check(v?.id===db.databaseId&&v.status==='ACTIVE'&&v.dbName===p.database&&a?.length===1&&a[0].managedDatabaseId===db.databaseId&&a[0].projectId===b.projectId&&a[0].serviceId===b.serviceId&&a[0].productEnvironmentId===b.environmentId&&a[0].providerBranchId===db.providerBranchId,'GATEWAY_DATABASE_ATTACHMENT_CONFLICT');
  const c=await request('GET','/v1/kaiki/databases/'+db.databaseId+'/branches/'+encodeURIComponent(db.providerBranchId)+'/connection'),url=c?.connection_targets?.direct?.connection_uri;
  check(typeof url==='string'&&/^postgres(?:ql)?:\/\//.test(url)&&c.db_name===p.database&&c.connection_targets.direct.mode==='direct'&&digest(url)===db.uriDigest,'GATEWAY_DATABASE_CONNECTION_CONFLICT');
  let u;try{u=new URL(url)}catch{fail('GATEWAY_DATABASE_CONNECTION_CONFLICT')}
  check(decodeURIComponent(u.pathname.slice(1))===p.database,'GATEWAY_DATABASE_CONNECTION_CONFLICT');
  resolved={verified:true,planDigest:p.planDigest,database:p.database,profileDigest:p.profileDigest,profile:x,databaseUrl:url};return resolved;
 }
 async function readEnvironment(){
  // Recheck actual attachment/Direct URI before accepting prepared config.
  resolved=null;const mat=await resolveMaterial(),c=await config(),out={};
  const e=stagingProof(c);
  for(const k of keys){const z=c.map.get(k);check(z,'GATEWAY_CONFIG_NOT_PREPARED');
   check(z.environmentId===b.environmentId&&z.inherited===false,'GATEWAY_CONFIG_SCOPE_CONFLICT');
   if(k==='P22_STAGE26_DATABASE_URL'){
    check(z.isSecret===true,'GATEWAY_DATABASE_SECRET_REQUIRED');
    // The existing protected custodian verified the *actual* scoped value
    // against this URI digest and final metadata snapshot. A masked note
    // is never read as a value. No plaintext secret is emitted.
    check(e.verifiedDatabaseUriDigest===digest(mat.databaseUrl)&&(z.value===null||typeof z.value==='string'&&digest(z.value)===e.verifiedDatabaseUriDigest),'GATEWAY_DATABASE_CONNECTION_CONFLICT');
    out[k]=mat.databaseUrl;
   }else{check(z.isSecret===false&&typeof z.value==='string','GATEWAY_CONFIG_VALUE_UNKNOWN');out[k]=z.value}
  }return out;
 }
 // Retain the generic lifecycle port interface but forbid CI config writes.
 // Native scoped preparation and protected readback precede the CI dispatch.
 return Object.freeze({resolveMaterial,readEnvironment,writeMissingAtomically:async()=>fail('GATEWAY_CONFIG_NOT_PREPARED'),assertNoIndependentAuto:async()=>{await readEnvironment();return true},service,snapshotDigest:async()=>snapshot(await config())});
}
// Await the provider's own serving state, not GAS7's nested provider inspector.
export function createNativeObservation({approval,request,readyRequest}){
 const p=approval.plan,b=approval.provider,check=(x,c)=>{if(!x)throw protectedGatewayError(c)},uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(x),gen=x=>typeof x==='string'&&/^(0|[1-9][0-9]{0,19})$/.test(x);
 return async stage=>{
  if(stage==='DELIVERY'){
   const v=await request('GET','/v1/environments/'+b.environmentId+'/serving'),d=v?.desired,o=v?.observed;
   check(v?.environmentId===b.environmentId&&d&&o&&gen(d.generation)&&typeof d.activeEverywhere==='boolean'&&typeof o.known==='boolean','GATEWAY_NATIVE_SERVING_UNKNOWN');
   if(!o.known||!d.activeEverywhere||!uuid(d.releaseId)||d.releaseId!==o.releaseId||!uuid(o.deploymentId)||BigInt(d.generation)<=BigInt(p.previous.generation))return 'PENDING';
   const row=await request('GET','/v1/deployments/'+o.deploymentId);
   check(row?.id===o.deploymentId&&row.projectId===b.projectId&&row.environmentId===b.environmentId&&row.serviceId===b.serviceId&&row.isPreview===false&&typeof row.status==='string','GATEWAY_NATIVE_DEPLOYMENT_CONFLICT');
   if(row.commitSha===p.previous.commitSha)return 'PENDING';
   check(row.commitSha===p.sourceSha,'GATEWAY_NATIVE_DEPLOYMENT_CONFLICT');
   check(!['FAILED','CANCELLED'].includes(row.status),'GATEWAY_NATIVE_DEPLOYMENT_FAILED');
   return row.status==='LIVE'?'COMPLETE':'PENDING';
  }
  if(stage==='READY'){
   const v=await readyRequest(b.origin+'/readyz');
   if(v?.status===503&&v.body?.status==='not_ready')return 'PENDING';
   check(v?.status===200&&v.body?.status==='ready'&&v.body?.backup==='DEFERRED','GATEWAY_READINESS_UNCONFIRMED');
   return 'COMPLETE';
  }
  return null;
 };
}
export function createProtectedRunner({approval,holder,gas7,github,providerRequest,readyRequest,digest,runP22FirstInstall,clock=()=>Date.now(),wait,readAttempts=90,resumeHolder=null,recoverClaim=false,progress=()=>{}}){
 const fail=c=>{throw protectedGatewayError(c)},check=(x,c)=>{if(!x)fail(c)},p=approval.plan,{planDigest,...material}=p;
 check(p.planDigest===digest(material)&&p.profileDigest===digest(approval.profile)&&p.server==='P22'&&p.mode==='FIRST_INSTALL','GATEWAY_PLAN_DIGEST_CONFLICT');
 const basic={targetRef:p.targetRef,planDigest:p.planDigest,holder};
 function qualifyEvidence(){
  const q=approval.preflightQualification,e=q?.evidence;
  check(e&&q?.version===1&&q.evidenceDigest===digest(e)&&e.kind==='OWNER_CUSTODY_P22_PREFLIGHT_V1'&&e.planDigest===p.planDigest&&
   digest(e.provider)===digest(approval.provider)&&digest(e.previous)===digest(p.previous)&&digest(e.databaseBinding)===digest(approval.databaseBinding)&&
   e.drainEvidenceRef===p.drainEvidenceRef&&e.promotionEvidenceRef===p.promotionEvidenceRef&&e.cutoverEvidenceRef===p.cutoverEvidenceRef&&
   e.deliveryEvidenceRef===p.deliveryEvidenceRef&&e.installationAuthorizationRef===p.installationAuthorizationRef&&
   e.priorWriterFenced===true&&e.isolatedDatabaseAuthorized===true&&e.exclusiveServingWriter===true&&e.nativeAutoRetained===true&&
   Number.isSafeInteger(e.observedAt)&&e.observedAt<=clock()&&Number.isSafeInteger(e.validUntil)&&e.validUntil>clock()&&e.validUntil<=p.validUntil,
   'GATEWAY_PROTECTED_PREFLIGHT_EVIDENCE_REQUIRED');
 }
 let lastProgress=null;
 const status=async()=>{const s=await gas7.control('gas7.gatewayStatus',basic);check(s?.planDigest===p.planDigest&&s.identityDigest===p.identityDigest&&['PREPARING','INSTALLED'].includes(s.state),'GATEWAY_PROTECTED_STATE_UNKNOWN');
  const stages=Object.fromEntries(['CONFIGURE','ADMISSION','CLAIM','PROMOTE','DELIVERY','SETTLEMENT','FINISH','READY'].filter(k=>['ATTEMPTED','COMPLETE'].includes(s.journal?.stages?.[k])).map(k=>[k,s.journal.stages[k]]));
  const safe=JSON.stringify({state:s.state,stages,delivery:!!s.delivery||!!s.currentDelivery,startup:!!s.startup||s.state==='INSTALLED',normalPlaneActive:s.normalPlaneActive===true});
  if(safe!==lastProgress){lastProgress=safe;progress(safe)}return s};
 const env=createOnrezaGatewayPorts({approval,request:providerRequest,protectedStatus:status,digest,clock});
 const configRead=createMissingConfiguration(env);
 const verifyPrepared=async()=>check(await configRead.read(p)==='COMPLETE','GATEWAY_CONFIG_NOT_PREPARED');
 const journal={
  async withExclusive(target,fn){
   check(target===p.targetRef,'GATEWAY_LEASE_DENIED');
   const renewing=Object.hasOwn(approval,'renewalFrom');
   if(renewing){
    check(recoverClaim===true&&resumeHolder!==null,'GATEWAY_RENEWAL_AUTHORIZATION_INVALID');
    qualifyEvidence();await verifyPrepared();
    const ref=await github.request('GET','https://api.github.com/repos/luxhypnomaster/sulfi-hypnotherapy/git/ref/'+p.releaseRef.slice(5));
    check(ref?.ref===p.releaseRef&&ref.object?.sha===p.previous.commitSha,'GATEWAY_SERVING_REF_CONFLICT');
   }
   const v=await gas7.control('gas7.gatewayOpen',{targetRef:target,plan:p,profile:approval.profile,holder,resumeHolder,...(renewing?{renewalFrom:approval.renewalFrom}:{})});check(v?.state==='OPEN'&&v.planDigest===p.planDigest,'GATEWAY_LEASE_DENIED');
   try{
    const s=await status();
    if(s.state!=='INSTALLED'){
     if(recoverClaim===true&&s.journal?.stages?.CLAIM==='ATTEMPTED'&&s.effectIdle===true&&s.installedOperationId===null&&!s.activeClaim)check(p.validUntil>clock(),'GATEWAY_CLAIM_ADMISSION_EXPIRED');
     qualifyEvidence();
     if(!s.journal?.stages?.CONFIGURE)await verifyPrepared();
    }
    return await fn();
   }finally{const r=await gas7.control('gas7.gatewayClose',basic);check(r?.state==='CLOSED','GATEWAY_LEASE_CLOSE_UNKNOWN')}
  },
  async read(k){check(k.planDigest===p.planDigest,'GATEWAY_CHECKPOINT_CONFLICT');return (await status()).journal},
  async compareAndSet(k,expected,next){check(k.planDigest===p.planDigest,'GATEWAY_CHECKPOINT_CONFLICT');const r=await gas7.control('gas7.gatewayCheckpoint',{...basic,expected,next});return r?.state==='SAVED'&&digest(r.journal)===digest(next)}
 };
 const records={
  async admission(){return (await status()).admissionPresent?'COMPLETE':'MISSING'},
  async putAdmission(){await verifyPrepared();check((await gas7.control('gas7.gatewayAdmission',basic))?.state==='ADMITTED','GATEWAY_ADMISSION_UNKNOWN')},
  async settlement(){return (await status()).settlementPresent?'COMPLETE':'MISSING'},
  async putSettlement(_p,e){const r=await gas7.control('gas7.gatewaySettlement',basic);check(r?.state==='SETTLED'&&r.receiptId===e.receiptId,'GATEWAY_SETTLEMENT_UNKNOWN')}
 };
 const custody={async inspect(){
  const s=await status();
  if(s.state==='INSTALLED')return {...p,authorized:true,credentialsVerified:true,providerBindingVerified:true,identityDigest:s.identityDigest,currentAuthorityDigest:s.currentAuthorityDigest,installedOperationId:s.installedOperationId,durableReceipt:s.receipt};
  qualifyEvidence();await env.resolveMaterial();
  check(s.currentAuthorityDigest===p.authorityDigest,'GATEWAY_AUTHORITY_CONFLICT');
  // Explicit protected evidence references, actual prior provider and floor
  // checked in GAS7. Hosted workload identity verified by P22 startup.
  return {...p,authorized:true,credentialsVerified:true,providerBindingVerified:true,previousWriterFenced:true,databaseVerified:true,virginAuthority:true,installedOperationId:s.installedOperationId,effectIdle:s.effectIdle,activeClaim:s.activeClaim,terminalClaim:null,previousLive:s.previousLive,providerIdle:s.providerIdle,currentAuthorityDigest:s.currentAuthorityDigest};
 }};
 const provider={
  nativeObservation:createNativeObservation({approval,request:providerRequest,readyRequest}),
  async readDelivery(){
   const s=await status();if(s.state==='INSTALLED'){const r=s.receipt;return {state:'COMPLETE',verified:true,deliveryEvidenceRef:p.deliveryEvidenceRef,receiptId:r.receiptId,delivery:r.delivery,converged:true,live:true,startup:r.startup}}
   if(!s.delivery||!s.startup)return {state:'PENDING'};
   return {state:'COMPLETE',verified:true,deliveryEvidenceRef:p.deliveryEvidenceRef,receiptId:'deploy-'+p.operationId,delivery:s.delivery,converged:true,live:true,startup:s.startup};
  },
  async readReady(){
   const s=await status();if(s.state!=='INSTALLED'||!s.currentDelivery||s.normalPlaneActive!==true)return {state:'PENDING'};
   const v=await readyRequest(approval.provider.origin+'/readyz');if(v?.status===503&&v.body?.status==='not_ready')return {state:'PENDING'};
   check(v?.status===200&&v.body?.status==='ready'&&v.body?.backup==='DEFERRED','GATEWAY_READINESS_UNCONFIRMED');
   const after=await status();check(after.state==='INSTALLED'&&after.normalPlaneActive===true&&after.currentAuthorityDigest===s.currentAuthorityDigest&&digest(after.currentDelivery)===digest(s.currentDelivery),'GATEWAY_READINESS_CHANGED');
   return {state:'COMPLETE',ready:true,commitSha:p.sourceSha,authorityDigest:s.currentAuthorityDigest,activationComplete:true,authorizedChecks:true,physicalDeviceChecks:false};
  }
 };
 // Under the existing lease, check staged values and prior serving again
 // at the only promotion effect; all later stages use native receipts.
 const guardedGitHub={request:async(method,url,body)=>{
  if(method==='PATCH'){
   await verifyPrepared();const s=await status();
   check(s.state==='PREPARING'&&s.previousLive===true&&s.providerIdle===true&&s.activeClaim?.operationId===p.operationId&&s.activeClaim?.binding==='deploy:'+p.sourceSha,'GATEWAY_PROMOTION_DENIED');
  }
  return github.request(method,url,body);
 }};
 return Object.freeze({run:()=>runP22FirstInstall({plan:p,custody,environment:env,records,gas7:approval.gas7Broker,github:guardedGitHub,provider,journal,wait,readAttempts,clock,recoverClaim})});
}
