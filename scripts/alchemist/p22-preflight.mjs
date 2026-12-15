import {onrezaHistoricalCancelled,onrezaHistoricalUnreferenced} from '../../server/alchemist/coordinator/onreza-manual.mjs';
import {runtime,rootDirectory,verifyProvider} from './p22-execution-material.mjs';
// P22-PREFLIGHT: fixed target, GET-only diagnostics, no deployment authority.
function preflightModule(){
 const target=Object.freeze({projectId:'01a21334-6ca1-7504-b994-a3b2a35445d4',environmentId:'01a21334-6ca0-760d-ad58-0ae8114257f7',serviceId:'01a21334-6ca1-752c-ad19-2ace271bde70',branch:'deploy/task26-hobby-context',rootDirectory:'.',gitUrl:'https://github.com/luxhypnomaster/sulfi-hypnotherapy',previous:{deploymentId:'01a23ca8-0bdf-72b8-884b-2b626affd89c',releaseId:'a47f20cd-9a1b-4eb0-af3e-bc0780f2de86',generation:'98',commitSha:'e7715b77fb4003cf61632aeee0221d94288449b6'},p22Sha:'b961ffccb83b2a76b283a4fb942560730451f44e',appSha:'075aa35e3a3848eddc7159d9ed0b64fd9bc91a68'});
 const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(x);
 const sha=x=>typeof x==='string'&&/^[a-f0-9]{40}$/.test(x);
 const gen=x=>typeof x==='string'&&/^(0|[1-9][0-9]{0,19})$/.test(x);
 const present=x=>typeof x==='string'&&x.length>0;
 const token=x=>typeof x==='string'&&/^nrz_[A-Za-z0-9]{32}$/.test(x);
 const own=(x,k)=>x&&Object.hasOwn(x,k);
 const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
 const assert=(v,c='RESPONSE_CONFLICT')=>{if(!v)throw new DiagnosticError(c)};
 class DiagnosticError extends Error{}
 const fail=c=>{throw new DiagnosticError(c)};
 const credentialNames=['CLASPRC_JSON','GAS7_MVP_DEPLOY_APPROVAL','GAS7_GATEWAY_APPROVAL','GAS7_ONREZA_READER_TOKEN','P22_ONREZA_CONFIG_TOKEN','GOOGLE_WEB_CLIENT_ID'];
 const four=['P22_MVP_PROFILE_JSON','P22_STAGE26_DATABASE_URL','P22_GREENFIELD_COMMIT_SHA','P22_GREENFIELD_FIRST_START'];
 const secrets=['P22_GAS7_READER_CREDENTIAL_JSON','P22_GAS7_WORKLOAD_CREDENTIAL_JSON','P22_IAM_R1_SESSION_KEY','P22_IAM_R1_RATE_KEY','P22_DRIVE_VAULT_KEY','P22_DRIVE_CLIENT_SECRET'];
 const flags={P22_ENVIRONMENT:'staging',P22_IAM_R1:'enabled',P22_BACKUP:'disabled'};
 const blockedFlags={P22_STAGING_SYNTHETIC:'enabled',P22_STAGING_GOOGLE:'enabled',P22_DRIVE_BOOTSTRAP:'enabled',P22_ADMIN_IAM_WRITES:'enabled',P22_MIGRATION_MODE:'window'};
 const profileKeys=['version','database','scope','epoch','audience','endpoint','targetRef','readerSubject','machineSubject','machineAudience','buildPolicy','ratePolicies','javaPath','classpath'];
 const planKeys=['version','server','mode','operationId','targetRef','scope','epoch','sourceSha','runtimeSha','appSha','authorityDigest','identityDigest','profileDigest','planDigest','auto','previous','deliveryMode','releaseRef','database','startupOperationId','drainEvidenceRef','deliveryEvidenceRef','promotionEvidenceRef','cutoverEvidenceRef','installationAuthorizationRef','validUntil','backupDigest'];
 const configPath='/v1/projects/'+target.projectId+'/services/'+target.serviceId+'/config?environmentId='+target.environmentId;
 const servicesPath='/v1/projects/'+target.projectId+'/services';
 const projectPath='/v1/projects/'+target.projectId+'?serviceId='+target.serviceId;
 const servingPath='/v1/environments/'+target.environmentId+'/serving';
 const releasePath='/v1/environments/'+target.environmentId+'/releases';
 const listPath='/v1/kaiki/databases/?projectId='+target.projectId;
 function approvedPath(path){
  if([configPath,servicesPath,projectPath,servingPath,releasePath,releasePath+'?limit=100',listPath,'/v1/workspaces/?limit=100'].includes(path))return true;
  if(path.startsWith('/v1/deployments/project/'+target.projectId+'?limit=100&offset=')&&/^[0-9]{1,4}&isPreview=false$/.test(path.split('offset=')[1]))return true;
  const d=path.match(/^\/v1\/deployments\/([^/]+)$/);if(d)return uuid(d[1]);
  const b=path.match(/^\/v1\/kaiki\/databases\/([^/]+)(?:\/branches\/([A-Za-z0-9_-]{1,180})\/connection)?$/);return !!b&&uuid(b[1]);
 }
 function createReadTransport({fetcher,credentials,wait=async()=>{},timeoutSignal=()=>undefined}){
  return async function read(kind,path){
   assert(['reader','config'].includes(kind)&&approvedPath(path),'PATH_DENIED');
   const key=credentials[kind];assert(token(key),'CREDENTIAL_UNAVAILABLE');
   for(let i=0;i<3;i++){
    let r;try{r=await fetcher('https://api.onreza.ru'+path,{method:'GET',headers:{'X-API-Key':key,Accept:'application/json','Cache-Control':'no-cache'},redirect:'error',signal:timeoutSignal(15000)})}catch{fail('TRANSPORT_UNKNOWN')}
    if([429,502,503,504].includes(r.status)&&i<2){await wait(i+1);continue}
    if(r.status!==200)fail([401,403,404,429,502,503,504].includes(r.status)?'HTTP_'+r.status:'HTTP_OTHER');
    let body;try{const raw=await r.text();assert(typeof raw==='string'&&raw.length<=1048576,'RESPONSE_LIMIT');body=JSON.parse(raw)}catch(e){if(e instanceof DiagnosticError)throw e;fail('RESPONSE_INVALID')}
    return body;
   }fail('READ_EXHAUSTED');
  };
 }
 function safeError(e){return e instanceof DiagnosticError&&/^[A-Z0-9_]{1,80}$/.test(e.message)?e.message:'EXTERNAL_READ_UNKNOWN'}
 function parseOptional(raw){if(!present(raw))return null;try{const v=JSON.parse(raw);return v&&typeof v==='object'&&!Array.isArray(v)?v:null}catch{return null}}
 function material(raw){
  const a=parseOptional(raw),p=a?.plan,x=a?.profile,b=a?.databaseBinding;
  return {approval:present(raw)?a?'PRESENT':'INVALID':'MISSING',inputKind:a?.kind==='P22_GATEWAY_MATERIAL_V1'?'MATERIAL_V1':a?'APPROVAL':'NONE',intentMissing:['operationId','startupOperationId','validUntil','drainEvidenceRef','deliveryEvidenceRef','promotionEvidenceRef','cutoverEvidenceRef','installationAuthorizationRef'].filter(k=>!own(a?.intent,k)),planMissing:planKeys.filter(k=>!own(p,k)),profileMissing:profileKeys.filter(k=>!own(x,k)),databaseBindingMissing:['databaseId','attachmentId','providerBranchId','connectionMode','uriDigest'].filter(k=>!own(b,k)),providerMissing:['projectId','environmentId','serviceId','sourceId','gitUrl','rootDirectory','sourceRef','origin'].filter(k=>!own(a?.provider,k)),preflightQualification:!!a?.preflightQualification,configurationQualification:!!a?.configurationQualification};
 }
 function serviceCheck(v,sealedProvider){
  const a=v?.services?.filter(s=>s.serviceId===target.serviceId);assert(a?.length===1,'SERVICE_SCOPE_CONFLICT');const s=a[0];
  assert(uuid(s.sourceId)&&s.sourceType==='GIT'&&s.deletionRequestedAt===null&&[target.branch,'refs/heads/'+target.branch].includes(s.sourceRef)&&[target.gitUrl,target.gitUrl+'.git'].includes(s.gitUrl) ,'SERVICE_SOURCE_CONFLICT');assert(rootDirectory(s.rootDirectory),'SERVICE_ROOT_NOT_REPOSITORY');if(sealedProvider){try{verifyProvider(s,sealedProvider)}catch{fail('SEALED_PROVIDER_CONFLICT')}}return s;
 }
 function servingCheck(v){
  const d=v?.desired,o=v?.observed;assert(v?.environmentId===target.environmentId&&d&&o&&gen(d.generation)&&uuid(o.deploymentId)&&uuid(d.releaseId)&&uuid(o.releaseId)&&typeof d.phase==='string'&&typeof d.activeEverywhere==='boolean'&&typeof o.known==='boolean'&&(d.operationId===null||uuid(d.operationId)),'SERVING_UNKNOWN');
  return {generation:d.generation,operationId:d.operationId,desiredReleaseId:d.releaseId,releaseId:o.releaseId,deploymentId:o.deploymentId,converged:o.known&&d.activeEverywhere&&d.releaseId===o.releaseId};
 }
 function exactDeployment(d,id){
  assert(d?.id===id&&d.projectId===target.projectId&&d.environmentId===target.environmentId&&d.serviceId===target.serviceId&&d.isPreview===false&&sha(d.commitSha)&&typeof d.isActive==='boolean'&&typeof d.status==='string','DEPLOYMENT_SCOPE_CONFLICT');return d;
 }
 async function idle(read,kind,before,initial,approval,oldPlan){
  const building=new Set(['PENDING','QUEUED','BUILDING','UPLOADING','INGESTING','SMOKE_TESTING']),settled=new Set(['SKIPPED','LIVE','STOPPED','FAILED','CANCELLED']);
  let offset=0,total=null,historyReleases=null;const seen=new Set(),history=[];
  const pins=[target.previous,target.p22Sha,target.appSha,approval?.plan?.previous,approval?.preflightQualification?.evidence?.previous,oldPlan?.profile?.provider];
  const ops=[approval?.plan?.operationId??approval?.intent?.operationId??null,approval?.plan?.startupOperationId??approval?.intent?.startupOperationId??null];
  for(let page=0;page<10;page++){
   const v=await read(kind,'/v1/deployments/project/'+target.projectId+'?limit=100&offset='+offset+'&isPreview=false');
   assert(Array.isArray(v?.deployments)&&Number.isSafeInteger(v.total)&&v.total>=0&&v.total<=1000&&(total===null||v.total===total)&&v.deployments.length<=100&&offset+v.deployments.length<=v.total&&(offset===v.total||v.deployments.length>0),'INVENTORY_INCOMPLETE');total=v.total;
   for(const r of v.deployments){
    assert(uuid(r?.id)&&!seen.has(r.id)&&r.isPreview===false&&(sha(r.commitSha)||onrezaHistoricalCancelled(r))&&typeof r.isActive==='boolean'&&(building.has(r.status)||settled.has(r.status)),'INVENTORY_UNKNOWN');seen.add(r.id);
    if(!sha(r.commitSha)){
     const detail=await read(kind,'/v1/deployments/'+r.id);
     if(historyReleases===null)historyReleases=await read(kind,releasePath+'?limit=100');
     assert(onrezaHistoricalUnreferenced({row:r,detail,scope:target,serving:initial,releases:historyReleases,pinned:pins,operations:ops}),'INVENTORY_UNKNOWN');history.push({row:r,detail});continue;
    }
    if(!building.has(r.status)&&!(r.commitSha===target.p22Sha&&r.status==='LIVE'&&r.isActive))continue;
    const d=await read(kind,'/v1/deployments/'+r.id);
    assert(d?.id===r.id&&d.projectId===target.projectId&&uuid(d.environmentId)&&uuid(d.serviceId)&&d.isPreview===false&&d.commitSha===r.commitSha&&d.status===r.status&&d.isActive===r.isActive,'INVENTORY_CHANGED');
    if(d.environmentId===target.environmentId&&d.serviceId===target.serviceId)fail(building.has(r.status)?'DELIVERY_IN_PROGRESS':'CANDIDATE_ALREADY_LIVE');
   }
   offset+=v.deployments.length;if(offset===total)break;
  }
  const final=await read(kind,servingPath);
  assert(total===offset&&same(before,servingCheck(final)),'SERVING_CHANGED_DURING_READ');
  if(history.length){
   const releases=await read(kind,releasePath+'?limit=100');assert(same(releases,historyReleases),'INVENTORY_CHANGED');
   for(const {row,detail} of history){const d=await read(kind,'/v1/deployments/'+row.id);assert(d?.correlationId===detail.correlationId&&onrezaHistoricalUnreferenced({row,detail:d,scope:target,serving:final,releases,pinned:pins,operations:ops}),'INVENTORY_CHANGED');}
   assert(same(final,await read(kind,servingPath)),'SERVING_CHANGED_DURING_READ');
  }
 }
 function configCheck(v,sourceId,approval,ownerSubject){
  const c=v?.context,e=c?.environment;assert(c?.productId===target.projectId&&c.serviceId===target.serviceId&&uuid(c.sourceId)&&(!sourceId||sourceId===c.sourceId)&&e?.productEnvironmentId===target.environmentId&&e.productId===target.projectId&&gen(c.workspaceBindingGeneration)&&gen(e.workspaceBindingGeneration)&&Array.isArray(v.effective)&&Array.isArray(v.variables),'CONFIG_SCOPE_CONFLICT');
  const map=new Map();for(const z of v.effective){assert(typeof z?.key==='string'&&!map.has(z.key)&&typeof z.isSecret==='boolean','CONFIG_AMBIGUOUS');map.set(z.key,z)}
  const out={required:{},existingSecrets:{},runtimeFlags:{},legacyFlags:{},owner:'UNKNOWN',profileMissing:[],profileMatchesApproval:'UNKNOWN',backupConfiguration:{status:'DEFERRED_STAGE2',effectiveMode:map.get('P22_BACKUP')?.isSecret===false&&map.get('P22_BACKUP').value==='disabled'?'DISABLED':'UNVERIFIED_OR_CONFLICT'},applicationConfiguration:{}};
  for(const k of four){
   const z=map.get(k);let state='MISSING';
   if(z){state=z.environmentId!==target.environmentId||z.inherited!==false?'SCOPE_CONFLICT':z.value===null?z.isSecret?'MASKED':'UNKNOWN':typeof z.value==='string'&&z.value.length?'PRESENT':'INVALID';
    if(k==='P22_STAGE26_DATABASE_URL'&&!z.isSecret)state='CATEGORY_CONFLICT';
    if(k!=='P22_STAGE26_DATABASE_URL'&&z.isSecret)state='CATEGORY_CONFLICT';
    if(k==='P22_GREENFIELD_COMMIT_SHA'&&state==='PRESENT'&&z.value!==target.p22Sha)state='VALUE_CONFLICT';
    if(k==='P22_GREENFIELD_FIRST_START'&&state==='PRESENT'&&(!/^[A-Za-z0-9_-]{1,180}$/.test(z.value)||z.value==='true'||z.value==='false'||approval?.plan?.operationId===z.value||approval?.plan?.startupOperationId&&approval.plan.startupOperationId!==z.value))state='VALUE_CONFLICT';
    if(k==='P22_MVP_PROFILE_JSON'&&state==='PRESENT'){
     const x=parseOptional(z.value);out.profileMissing=profileKeys.filter(f=>!own(x,f));
     if(!x||out.profileMissing.length||Object.keys(x).length!==profileKeys.length||x.version!==1||typeof x.javaPath!=='string'||!x.javaPath.startsWith('/')||!x.javaPath.endsWith('/vendor/iam-attestation/jre/bin/java')||x.classpath!==x.javaPath.slice(0,-'jre/bin/java'.length)+'lib/*')state='INVALID';
     if(approval?.profile&&x){const stable=v=>Array.isArray(v)?v.map(stable):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])])):v;out.profileMatchesApproval=same(stable(x),stable(approval.profile))?'MATCH':'CONFLICT';if(out.profileMatchesApproval==='CONFLICT')state='VALUE_CONFLICT'}
    }
   }out.required[k]=state;
  }
  for(const k of secrets){const z=map.get(k);out.existingSecrets[k]=!z?'MISSING':z.isSecret?'PRESENT':'CATEGORY_CONFLICT'}
  for(const [k,value] of Object.entries(flags)){const z=map.get(k);out.runtimeFlags[k]=!z?'MISSING':z.isSecret?'UNKNOWN':z.value===value?'MATCH':'CONFLICT'}
  for(const [k,value] of Object.entries(blockedFlags)){const z=map.get(k);out.legacyFlags[k]=!z?'ABSENT':z.isSecret?'UNKNOWN':z.value===value?'CONFLICT':'CLEAR'}
  const e0=map.get('P22_E0_PROFILE');out.legacyFlags.P22_E0_PROFILE=!e0?'ABSENT':e0.isSecret?'UNKNOWN':e0.value?'CONFLICT':'CLEAR';
  for(const k of ['P22_DRIVE_PROBE_FOLDER_ID','P22_DRIVE_CLIENT_ID','P22_GOOGLE_WEB_AUDIENCE']){
   const z=map.get(k);out.applicationConfiguration[k]=!z?'MISSING':z.isSecret?'CATEGORY_CONFLICT':typeof z.value==='string'&&z.value.length?'PRESENT':'INVALID';
  }
  const o=map.get('P22_GOOGLE_OWNER_SUBJECTS');if(!o)out.owner='MISSING';else if(o.value===null)out.owner=o.isSecret?'MASKED':'UNKNOWN';else{let a;try{a=JSON.parse(o.value)}catch{}out.owner=!Array.isArray(a)||a.length!==1?'CONFLICT':ownerSubject?a[0]===ownerSubject?'MATCH':'CONFLICT':'PRESENT_UNVERIFIED'}
  return out;
 }
 async function database(read,kind,approval,hash,sqlInspect=null){
  const v=await read(kind,listPath);assert(Array.isArray(v?.data)&&v.data.length<=1000,'DATABASE_LIST_UNKNOWN');
  const matches=[];for(const d of v.data){
   assert(uuid(d?.id)&&Array.isArray(d.projectAttachments),'DATABASE_LIST_UNKNOWN');
   for(const a of d.projectAttachments)if(a.projectId===target.projectId&&a.serviceId===target.serviceId&&a.productEnvironmentId===target.environmentId)matches.push({d,a});
  }
  if(matches.length!==1)fail(matches.length?'DATABASE_ATTACHMENT_AMBIGUOUS':'DATABASE_ATTACHMENT_MISSING');
  const {d,a}=matches[0];assert(uuid(a.id)&&a.managedDatabaseId===d.id&&typeof a.providerBranchId==='string'&&/^[A-Za-z0-9_-]{1,180}$/.test(a.providerBranchId),'DATABASE_ATTACHMENT_CONFLICT');
  const expected=approval?.databaseBinding;
  if(expected)assert(expected.databaseId===d.id&&expected.attachmentId===a.id&&expected.providerBranchId===a.providerBranchId&&expected.connectionMode==='direct','DATABASE_APPROVAL_CONFLICT');
  const actual=await read(kind,'/v1/kaiki/databases/'+d.id),aa=actual?.projectAttachments?.filter(x=>x.id===a.id);
  assert(actual?.id===d.id&&actual.status==='ACTIVE'&&typeof actual.dbName==='string'&&aa?.length===1&&aa[0].managedDatabaseId===d.id&&aa[0].projectId===target.projectId&&aa[0].serviceId===target.serviceId&&aa[0].productEnvironmentId===target.environmentId&&aa[0].providerBranchId===a.providerBranchId,'DATABASE_ATTACHMENT_CONFLICT');
  const c=await read(kind,'/v1/kaiki/databases/'+d.id+'/branches/'+a.providerBranchId+'/connection'),u=c?.connection_targets?.direct;
  assert(c?.db_name===actual.dbName&&u?.mode==='direct'&&typeof u.connection_uri==='string'&&/^postgres(?:ql)?:\/\//.test(u.connection_uri),'DATABASE_CONNECTION_CONFLICT');
  let uri;try{uri=new URL(u.connection_uri)}catch{fail('DATABASE_CONNECTION_CONFLICT')}
  assert(['postgres:','postgresql:'].includes(uri.protocol)&&decodeURIComponent(uri.pathname.slice(1))===actual.dbName&&uri.hostname&&uri.username,'DATABASE_CONNECTION_CONFLICT');
  if(expected)assert(typeof hash==='function'&&/^[a-f0-9]{64}$/.test(expected.uriDigest||'')&&hash(u.connection_uri)===expected.uriDigest,'DATABASE_APPROVAL_CONFLICT');
  if(approval?.plan?.database!==undefined)assert(approval.plan.database===actual.dbName,'DATABASE_APPROVAL_CONFLICT');
  if(sqlInspect!==null){assert(typeof sqlInspect==='function'&&typeof hash==='function','SQL_INSPECTOR_REQUIRED');return sqlInspect({database:actual.dbName,connectionUri:u.connection_uri,exclusiveAttachment:actual.projectAttachments.length===1,databaseBinding:{databaseId:d.id,attachmentId:a.id,providerBranchId:a.providerBranchId,connectionMode:'direct',uriDigest:hash(u.connection_uri)}});}
  // Ordinary diagnostics receive only facts, never identifiers, URI, passwords, digests.
  return {attachment:'MATCH',connectionIdentity:'MATCH',connectionMode:'DIRECT',approvedBinding:expected?'MATCH':'MISSING',isolation:'NOT_ATTESTED',sqlConnectivity:'NOT_RUN'};
 }
 async function diagnose({env,read,googleRead=async()=>({owner:'NOT_RUN',activeRuntime:'NOT_RUN'}),hash}){
  const a=parseOptional(env.GAS7_GATEWAY_APPROVAL),old=parseOptional(env.GAS7_MVP_DEPLOY_APPROVAL),oldPlan=old?.provisioning?.plan,result={version:1,mode:'P22-PREFLIGHT',readOnly:true,credentials:Object.fromEntries(credentialNames.map(k=>[k,present(env[k])])),material:material(env.GAS7_GATEWAY_APPROVAL),checks:{},existingGas7Material:{approval:present(env.GAS7_MVP_DEPLOY_APPROVAL)?old?'PRESENT':'INVALID':'MISSING',provisioningPlan:!!oldPlan,profile:!!oldPlan?.profile,providerReadMetadata:!!oldPlan?.providerRead,ownerUid:!!oldPlan?.ownerUid,registryScope:!!oldPlan?.profile?.authority?.scope,registryEpoch:!!oldPlan?.profile?.authority?.epoch},providerSemantics:{stagedUntilNextDeployment:'DOCUMENTED_NOT_LIVE_TESTED',missingOnlyAtomicBatch:'NOT_ATTESTED',exclusiveWriter:'NOT_ATTESTED',maskedSecretNoteBinding:'NOT_ATTESTED',safeWriteQualification:'NOT_ATTESTED'},decision:'HOLD'};
  const run=async(name,fn)=>{try{result.checks[name]={state:'PASS',...await fn()};return true}catch(e){result.checks[name]={state:'BLOCKED',code:safeError(e)};return false}};
  let ownerSubject=null,sealedProvider=null;
  await run('google',async()=>{const v=await googleRead();ownerSubject=typeof v?.ownerSubject==='string'?v.ownerSubject:null;sealedProvider=v?.sealedProvider??null;return {owner:['MATCH','UNAVAILABLE','DENIED','UNKNOWN'].includes(v?.owner)?v.owner:'UNKNOWN',activeRuntime:['V13_MATCH','CONFLICT','UNAVAILABLE','UNKNOWN'].includes(v?.activeRuntime)?v.activeRuntime:'UNKNOWN',scriptAcl:['MATCH','CONFLICT','UNAVAILABLE','UNKNOWN'].includes(v?.scriptAcl)?v.scriptAcl:'UNKNOWN',registry:['MATCH','CONFLICT','UNAVAILABLE','UNKNOWN'].includes(v?.registry)?v.registry:'UNKNOWN',protectedFloor:'NOT_ATTESTED',scriptProperties:'NOT_ACCESSIBLE_VIA_READ_API',sealedProvider:sealedProvider?'MATCH':v?.sealedProviderState==='ROOT_CONFLICT'?'ROOT_CONFLICT':v?.sealedProviderState==='SEAL_CONFLICT'?'SEAL_CONFLICT':'UNVERIFIED'}});
  const g=result.checks.google;if(g.state==='PASS'&&[g.owner,g.activeRuntime,g.scriptAcl,g.registry,g.sealedProvider].some(v=>!['MATCH','V13_MATCH'].includes(v)))g.state='PARTIAL';
  const distinct=token(env.GAS7_ONREZA_READER_TOKEN)&&token(env.P22_ONREZA_CONFIG_TOKEN)&&env.GAS7_ONREZA_READER_TOKEN!==env.P22_ONREZA_CONFIG_TOKEN;
  result.credentials.distinctProviderCredentials=distinct;
  let workspaceId=null,sourceId=null;
  const available=['reader','config'].filter(k=>token(env[k==='reader'?'GAS7_ONREZA_READER_TOKEN':'P22_ONREZA_CONFIG_TOKEN']));
  const kinds=available.length?available:['reader'];
  for(const kind of kinds){
   let kindSource=null;
   await run(kind+'_service',async()=>{const s=serviceCheck(await read(kind,servicesPath),sealedProvider);if(sourceId!==null)assert(s.sourceId===sourceId,'SERVICE_SOURCE_CONFLICT');sourceId=s.sourceId;if(a?.provider?.sourceId!==undefined)assert(a.provider.sourceId===sourceId,'SERVICE_APPROVAL_CONFLICT');kindSource=s.sourceId;return {source:'MATCH',root:'REPOSITORY_ROOT',sealedBinding:sealedProvider?'MATCH':'UNVERIFIED'}});
   await run(kind+'_auto',async()=>{const v=await read(kind,projectPath);assert((v?.id===target.projectId||v?.productId===target.projectId)&&uuid(v.workspaceId)&&v.autoDeployEnabled===true,'AUTO_OR_PROJECT_CONFLICT');if(workspaceId!==null)assert(workspaceId===v.workspaceId,'WORKSPACE_CONFLICT');workspaceId=v.workspaceId;return {nativeAuto:'ENABLED'}});
   await run(kind+'_grants',async()=>{const v=await read(kind,'/v1/workspaces/?limit=100');assert(workspaceId&&Array.isArray(v?.workspaces)&&v.hasMore===false,'GRANT_METADATA_UNKNOWN');const rows=v.workspaces.filter(x=>x.id===workspaceId);assert(rows.length===1&&Array.isArray(rows[0].permissions)&&rows[0].permissions.every(x=>typeof x==='string'),'GRANT_METADATA_UNKNOWN');const p=rows[0].permissions;return {scopeMetadata:'AVAILABLE',projectsRead:p.includes('projects.read'),deploymentsRead:p.includes('deployments.read'),envRead:p.includes('env.read'),envWrite:p.includes('env.write'),serviceWriteProbe:'NOT_RUN'}});
   await run(kind+'_previous',async()=>{const initial=await read(kind,servingPath),s=servingCheck(initial);assert(s.converged&&s.generation===target.previous.generation&&s.deploymentId===target.previous.deploymentId&&s.releaseId===target.previous.releaseId,'PREVIOUS_SERVING_CONFLICT');const d=exactDeployment(await read(kind,'/v1/deployments/'+s.deploymentId),s.deploymentId);assert(d.status==='LIVE'&&d.isActive&&d.commitSha===target.previous.commitSha,'PREVIOUS_DEPLOYMENT_CONFLICT');const r=await read(kind,releasePath),rows=r?.releases?.filter(x=>x.releaseId===s.releaseId);assert(rows?.length===1&&rows[0].deploymentId===s.deploymentId&&['SHA256','BLAKE3'].includes(rows[0].contentDigest?.algorithm)&&/^[a-f0-9]{64}$/.test(rows[0].contentDigest?.value||''),'RETAINED_RELEASE_UNKNOWN');await idle(read,kind,s,initial,a,oldPlan);return {previousLive:'MATCH',retainedRelease:'MATCH',inventory:'IDLE_SNAPSHOT',exclusiveWriter:'NOT_ATTESTED'}});
   await run(kind+'_configuration',async()=>{assert(kindSource!==null,'SOURCE_NOT_VERIFIED');return configCheck(await read(kind,configPath),kindSource,a,ownerSubject)});
   await run(kind+'_database',async()=>{assert(kindSource!==null,'SOURCE_NOT_VERIFIED');return database(read,kind,a,hash)});
  }
  if(!available.includes('reader'))result.checks.reader_credential={state:'BLOCKED',code:present(env.GAS7_ONREZA_READER_TOKEN)?'CREDENTIAL_FORMAT_INVALID':'GAS7_ONREZA_READER_TOKEN_MISSING'};
  if(!available.includes('config'))result.checks.config_credential={state:'BLOCKED',code:present(env.P22_ONREZA_CONFIG_TOKEN)?'CREDENTIAL_FORMAT_INVALID':'P22_ONREZA_CONFIG_TOKEN_MISSING'};
  else if(!distinct)result.checks.config_credential={state:'BLOCKED',code:'DISTINCT_CONFIG_CREDENTIAL_NOT_VERIFIED'};
  for(const kind of kinds){
   const source=result.checks[kind+'_service'];if(source?.state==='PASS'&&source.sealedBinding!=='MATCH')source.state='PARTIAL';
   const g=result.checks[kind+'_grants'];if(g?.state==='PASS'&&(!g.envRead||!g.projectsRead||!g.deploymentsRead||kind==='config'&&!g.envWrite))g.state='PARTIAL';
   const c=result.checks[kind+'_configuration'];if(c?.state==='PASS'&&([...Object.values(c.required),...Object.values(c.existingSecrets),...Object.values(c.runtimeFlags),...Object.values(c.legacyFlags),...Object.values(c.applicationConfiguration),c.owner].some(v=>!['MATCH','PRESENT','MASKED','CLEAR','ABSENT'].includes(v))))c.state='PARTIAL';
  }
  // No diagnostic result is authorization to write. Missing material and
  // unsupported provider semantics remain explicit, even when GETs pass.
  return result;
 }
 return {target,approvedPath,createReadTransport,diagnose,inspectDatabase:database};
}
export const {target,approvedPath,createReadTransport,diagnose,inspectDatabase}=preflightModule();
