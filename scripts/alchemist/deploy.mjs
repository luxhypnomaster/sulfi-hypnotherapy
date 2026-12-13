// Trusted-main deployment only. Credentials never enter GAS source/artifacts.
import {existsSync,readFileSync,writeFileSync,mkdirSync,readdirSync,rmSync} from 'node:fs';
import {resolve,join} from 'node:path';import {pathToFileURL} from 'node:url';
import {execFile} from 'node:child_process';import {promisify} from 'node:util';import {createHash,randomBytes} from 'node:crypto';
import {deployCore,SERVER_NAME,OLD_SCRIPT} from './deploy-core.mjs';
import {deployMvp,sourceFingerprint,resolveMvpInstallerPin,awaitMvpRead,readInitialConfig} from '../../server/alchemist/coordinator/deploy-dormant.mjs';
import {gas7ProvisionDiagnosticCode} from '../../server/alchemist/coordinator/build-dormant.mjs';
import {verifiedDeployIdentity} from './deploy-identity.mjs';
import {verifyPinnedTarget,freshPrivateAcl} from './deploy-target.mjs';
import {readScriptAcl,resolveRegistryPlan} from './script-acl.mjs';
import {commissionGas7} from './greenfield-genesis.mjs';
import {takeProviderReadSecret,resolveProviderReadSecret} from './provider-read-secret.mjs';
const run=promisify(execFile),sha=x=>createHash('sha256').update(x).digest('hex');
const readiness=JSON.parse(readFileSync(new URL('../../server/alchemist/deployment-readiness.json',import.meta.url)));
function abort(code){console.error(code);process.exit(78);}
// Once the approved GAS7 source is integrated, the old GAS6 mutating route
// must never run by default. Exact protected approval is mandatory.
const gas7SourcePresent=existsSync(new URL('../../server/alchemist/coordinator/mvp-private-bindings.mjs',import.meta.url));
if(!process.env.CLASPRC_JSON)abort('AUTH_PENDING: GITHUB_SECRET_MISSING');
if(readiness.fullSourceVerified!==true)abort('DEPLOY_BLOCKED: FULL_SOURCE_NOT_VERIFIED; no credentials written and no project created');
if(process.env.GITHUB_EVENT_NAME!=='workflow_dispatch'||process.env.GITHUB_REF!=='refs/heads/main'||process.env.GITHUB_REPOSITORY!=='luxhypnomaster/sulfi-hypnotherapy')abort('TRUSTED_MAIN_REQUIRED');
let gas7Approval=null;
if(process.env.GAS7_MVP_DEPLOY_APPROVAL){
 try{gas7Approval=JSON.parse(process.env.GAS7_MVP_DEPLOY_APPROVAL);}catch{abort('GAS7_MVP_APPROVAL_INVALID');}
 delete process.env.GAS7_MVP_DEPLOY_APPROVAL;
}
if(gas7SourcePresent&&!gas7Approval)abort('GAS7_MVP_DEPLOY_APPROVAL_REQUIRED');
if(!gas7SourcePresent&&gas7Approval)abort('GAS7_MVP_SOURCE_REQUIRED');
// Opt-in only: no authority mutation on an ordinary deployment.
const initializeOwner=gas7Approval?.initializeOwner===true;
if(gas7Approval&&Object.hasOwn(gas7Approval,'initializeOwner')&&
 (!initializeOwner||gas7Approval.provisioning?.plan?.profile?.mode!=='MVP_MANUAL'))
 abort('GAS7_GENESIS_APPROVAL_REQUIRED');
// Explicit opt-in in the existing protected approval, never inferred from missing inputs.
const registryReadback=gas7Approval?.registryReadback===true;
if(gas7Approval&&Object.hasOwn(gas7Approval,'registryReadback')&&
 (!registryReadback||!initializeOwner||gas7Approval.provisioning?.plan?.profile?.mode!=='MVP_MANUAL'))
 abort('GAS7_REGISTRY_APPROVAL_REQUIRED');
let providerReadSecret;
try{providerReadSecret=takeProviderReadSecret(gas7Approval,process.env);}
catch(e){abort(e.message);}
if(registryReadback)delete gas7Approval.registryReadback;
const temp=process.env.RUNNER_TEMP;if(!temp)abort('RUNNER_TEMP_REQUIRED');
const tool=resolve(temp,'clasp-tool/node_modules/@google/clasp'),cli=resolve(temp,'clasp-tool/node_modules/.bin/clasp'),work=resolve(temp,'alchemist-deployment'),credential=resolve(temp,'alchemist.clasprc.json');
mkdirSync(work,{recursive:true,mode:0o700});
const evidence=resolve(temp,'alchemist-evidence');mkdirSync(evidence,{recursive:true,mode:0o700});
let last={stage:'AUTH_PENDING',fullE2E:false};
function checkpoint(v){last={...last,...v};writeFileSync(join(evidence,'DEPLOYMENT.json'),JSON.stringify(last,null,2),{mode:0o600});console.log('DEPLOY_STAGE='+v.stage);console.log('DEPLOY_CHECKPOINT='+JSON.stringify({stage:last.stage,sourceSha:last.sourceSha,installerSha:last.installerSha,installMode:last.installMode,version:last.version,candidateHash:last.candidateHash,endpoint:last.endpoint,reason:last.reason,fullE2E:false,androidVerified:false}));}
try{
 JSON.parse(process.env.CLASPRC_JSON);writeFileSync(credential,process.env.CLASPRC_JSON,{mode:0o600});delete process.env.CLASPRC_JSON;
 if(!existsSync(cli))throw Error('PINNED_CLASP_NOT_INSTALLED');
 const {FileCredentialStore}=await import(pathToFileURL(join(tool,'build/src/auth/file_credential_store.js')));
 const {getAuthorizedOAuth2Client}=await import(pathToFileURL(join(tool,'build/src/auth/auth.js')));
 const store=new FileCredentialStore(credential),saved=await store.load('default'),client=await getAuthorizedOAuth2Client(store,'default');
 await client.getAccessToken();
 const {token,identity}=await verifiedDeployIdentity(client,saved);
 checkpoint({stage:'AUTH_VERIFIED'});
 const installerSha=process.env.GITHUB_SHA;
 if(!/^[a-f0-9]{40}$/.test(installerSha||''))throw Error('SOURCE_SHA_REQUIRED');
 const pin=gas7Approval?resolveMvpInstallerPin(gas7Approval,installerSha):{mode:'INSTALL',installerSha,sourceSha:installerSha};
 const sourceSha=pin.sourceSha;
 if(pin.mode!=='INSTALL'&&(!initializeOwner||gas7Approval.provisioning==null))throw Error('MVP_RESUME_EXACT_APPROVAL_REQUIRED');
 // Independently reconstruct the approved runtime candidate, not the live
 // source. In resume modes use the approved immutable runtime SHA, not the
 // new installer SHA. Any changed build input is detected by its fingerprint.
 checkpoint({stage:'INSTALLER_PIN_VERIFIED',installerSha,sourceSha,installMode:pin.mode});
 await run(process.execPath,['scripts/alchemist/build.mjs',join(work,'source'),...(gas7Approval?['--gas7-mvp',sourceSha,...(gas7Approval.manifestChange==='ADD_DOCS_V1'?['--docs-v1']:[])]:[])],{cwd:process.cwd()});
 const config={fullSourceVerified:true,ownerSubject:identity.sub,ownerEmail:identity.email,
   ciAudience:saved.client_id,androidWebAudience:process.env.GOOGLE_WEB_CLIENT_ID||null,
   projectFolderId:'1b-FP_emjwE5LpTyx4TFzkbzlffEE7pLl',sourceSha};
 if(!config.androidWebAudience||!/^[\w-]+\.apps\.googleusercontent\.com$/.test(config.androidWebAudience))throw Error('INVALID_ANDROID_OAUTH_AUDIENCE');
 let provisioning=null;
 // A null digest is an explicit unconfigured installation; never use the
 // legacy profile fallback. A later approved run with a verified plan pins
 // its digest in InitialConfig and uses the existing authenticated bootstrap.
 if(gas7Approval)config.gas7ProvisioningDigest=null;
 if(gas7Approval&&gas7Approval.provisioning!=null){
  let q=gas7Approval.provisioning;
  if(Object.keys(q).sort().join(',')!=='plan,providerReadKey,providerWriteKey')throw Error('GAS7_PROVISION_PLAN_INVALID');
  // Resolve only the fixed registry bindings using the already verified CI OWNER.
  // The concrete plan still passes the original validator and exact digest seal.
  if(registryReadback)q.plan=await resolveRegistryPlan(client,identity,q.plan);
  if(registryReadback)checkpoint({stage:'REGISTRY_BINDINGS_VERIFIED'});
  if(providerReadSecret!==null){
   q=await resolveProviderReadSecret(q,providerReadSecret);
   providerReadSecret=null;
   checkpoint({stage:'PROVIDER_READ_BINDING_VERIFIED'});
  }
  // Typed plan contains non-secret fields only. Raw provider credentials stay
  // in memory in this trusted process, never in the generated source or evidence.
  const {deriveGas7Provisioning}=await import('../../server/alchemist/coordinator/mvp-private-bindings.mjs');
  const derived=deriveGas7Provisioning(q.plan,config,sourceSha);
  for(const [kind,value,m] of [['read',q.providerReadKey,q.plan.providerRead],['write',q.providerWriteKey,q.plan.providerWrite]]){
   if(value!==null&&(typeof value!=='string'||!/^nrz_[A-Za-z0-9]{32}$/.test(value)||
      !m||sha(value)!==m.credentialSha256||m.validUntil<=Date.now()))throw Error('GAS7_PROVISION_PROVIDER_KEY_INVALID');
  }
  config.gas7ProvisioningDigest=sha(JSON.stringify(q.plan));
  if(gas7Approval.provisioningDigest!==undefined&&gas7Approval.provisioningDigest!==config.gas7ProvisioningDigest)
   throw Error('GAS7_PROVISION_DIGEST_CONFLICT');
  provisioning={...q,record:initializeOwner?derived.record:null};
  delete gas7Approval.provisioning; // never pass secret material to the deployment state machine
 }
 if(gas7Approval?.provisioningDigest!==undefined&&gas7Approval.provisioningDigest!==config.gas7ProvisioningDigest)
  throw Error('GAS7_PROVISION_DIGEST_CONFLICT');
 writeFileSync(join(work,'source','InitialConfig.js'),'var AlchemistInitialConfig='+JSON.stringify(config)+';\n',{mode:0o600});
 writeFileSync(join(work,'.claspignore'),'SOURCE_HASHES.json\n**/.*\n**/node_modules/**\n');
 const files=readdirSync(join(work,'source')).filter(n=>n.endsWith('.js')||n==='appsscript.json').map(name=>({name:name.replace(/\.js$|\.json$/,''),type:name.endsWith('.js')?'SERVER_JS':'JSON',source:readFileSync(join(work,'source',name),'utf8')}));
 const description='alchemist-production:'+sourceSha;
 async function google(method,url,data){try{return (await client.request({method,url,data})).data;}catch(e){const status=e.response?.status||503,raw=e.response?.data?.error?.errors?.[0]?.reason,reason=/^[A-Za-z_]{1,64}$/.test(raw||'')?raw.toUpperCase():'UNSPECIFIED';const service=url.includes('script.googleapis.com')?'SCRIPT':'DRIVE',resource=service==='SCRIPT'?(url.includes('/deployments/')?'DEPLOYMENT':url.includes('/deployments')?'DEPLOYMENTS':url.includes('/versions')?'VERSIONS':url.includes('/content')?'CONTENT':'PROJECT'):null;throw Error(service+(resource?'_'+resource:'')+'_'+method+'_'+status+'_'+reason);}}
 async function clasp(args){try{const r=await run(cli,['-A',credential,'--json',...args],{cwd:work,env:{...process.env,DEBUG:''},timeout:180000,maxBuffer:2*1024*1024});return args[0]==='push'?null:r.stdout.trim()?JSON.parse(r.stdout):null;}catch(e){if(/^(GOOGLE_|CLASP_)/.test(e.message))throw e;throw Error('CLASP_'+args[0].replaceAll('-','_').toUpperCase()+'_FAILED');}}
 function bind(id){writeFileSync(join(work,'.claspignore'),'SOURCE_HASHES.json\n**/.*\n**/node_modules/**\n');if(!id||id===OLD_SCRIPT||!/^[\w-]+$/.test(id))throw Error('UNSAFE_TARGET_SCRIPT');writeFileSync(join(work,'.clasp.json'),JSON.stringify({scriptId:id,rootDir:join(work,'source')}));}
 async function pages(url,key){const all=[],seen=new Set();let pageToken,n=0;do{
  if(++n>100||pageToken&&seen.has(pageToken))throw Error('SCRIPT_INVENTORY_INCOMPLETE');
  if(pageToken)seen.add(pageToken);
  const response=await google('GET',url+(url.includes('?')?'&':'?')+(pageToken?'pageToken='+encodeURIComponent(pageToken):''));
  if(!Array.isArray(response[key]))throw Error('SCRIPT_INVENTORY_INCOMPLETE');
  all.push(...response[key]);pageToken=response.nextPageToken;
 }while(pageToken);return all;}
 const scriptApi=id=>'https://script.googleapis.com/v1/projects/'+encodeURIComponent(id);
 const driveApi=id=>'https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(id);
 async function compare(id,expected,version){const response=await google('GET',scriptApi(id)+'/content'+(version?'?versionNumber='+version:''));
   if(response.files.length!==expected.length)throw Error('SOURCE_FILE_COUNT_MISMATCH');
   for(const f of expected){const actual=response.files.find(v=>v.name===f.name&&v.type===f.type);if(!actual)throw Error('SOURCE_FILE_MISSING');
    const same=f.type==='JSON'?JSON.stringify(JSON.parse(actual.source))===JSON.stringify(JSON.parse(f.source)):sha(actual.source)===sha(f.source);
    if(!same)throw Error('SOURCE_READBACK_MISMATCH');}
   writeFileSync(join(evidence,'SOURCE_HASHES.json'),JSON.stringify({sourceSha,files:expected.map(f=>({name:f.name,sha256:sha(f.source)}))},null,2));}
 async function broker(endpoint,body,timeoutMs=body?300000:15000){let response=await fetch(endpoint,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined,redirect:'manual',signal:AbortSignal.timeout(timeoutMs)});
   for(let i=0;response.status===302||response.status===303;i++){const u=new URL(response.headers.get('location'));if(i>=3||u.protocol!=='https:'||u.host!=='script.googleusercontent.com'||u.username||u.password)throw Error('CLOUD_RUNTIME_CONSENT_OR_ACCESS_REQUIRED');response=await fetch(u,{redirect:'manual',signal:AbortSignal.timeout(timeoutMs)});}
   if(response.status!==200||!response.headers.get('content-type')?.includes('application/json'))throw Error('CLOUD_RUNTIME_NOT_EXECUTABLE');return response.json();}
 const target=JSON.parse(readFileSync(new URL('../../server/alchemist/production-target.json',import.meta.url)));
 const adapter={checkpoint,
  async findProjects(title){const project=await google('GET',scriptApi(target.scriptId));return [verifyPinnedTarget(target,project,identity.email)];},
  async createProject(title){await clasp(['create-script','--type','standalone','--title',title,'--rootDir',join(work,'source')]);return JSON.parse(readFileSync(join(work,'.clasp.json'))).scriptId;},
  async markProject(id){await google('PATCH',driveApi(id),{appProperties:{alchemistTask16:'task16-production'}});},
  async inspectProject(id){const project=await google('GET',scriptApi(id));verifyPinnedTarget(target,project,identity.email);
    let acl;try{acl=await readScriptAcl(client,id,identity.email);}
    catch(e){if(e.response?.status!==403||e.response?.data?.error?.errors?.[0]?.reason!=='appNotAuthorizedToFile')throw Error('SCRIPT_ACL_READ_FAILED');
      if(gas7Approval){
        // The narrow clasp credential may not inspect the standalone script ACL.
        // Only a current protected OWNER-connector readback for this exact
        // script is acceptable; historical static ACL metadata is not enough.
        const a=gas7Approval.aclReadback,at=Date.parse(a?.checkedAt||''),now=Date.now();
        if(!a||a.scriptId!==id||a.evidenceRef!==gas7Approval.aclEvidenceRef||a.ownerSubject!==identity.sub||
          a.ownerOnly!==true||
          // Actual complete owner-only permission readback is authoritative;
          // Drive's shared summary can be true even for the verified private script.
          !(a.shared===false||a.completePermissions===true&&a.permissionCount===1&&
            a.privateVerified===true&&typeof a.sharedSummaryFlag==='boolean')||
          !Number.isFinite(at)||at>now||now-at>24*60*60*1000)
          throw Error('GAS7_CURRENT_SCRIPT_ACL_REQUIRED');
      }else freshPrivateAcl(target,identity.email);
      checkpoint({stage:'SCRIPT_ACL_VERIFIED_EXTERNAL_READBACK',scriptId:id});return {title:project.title,owned:true,private:true};}
    if(!acl.privateVerified)throw Error('UNSAFE_SCRIPT_ACL');
    writeFileSync(join(evidence,'SCRIPT_ACL.json'),JSON.stringify(acl));
    checkpoint({stage:'SCRIPT_ACL_COMPLETE_OWNER_ONLY',scriptId:id});
    return {title:project.title,owned:acl.ownerOnly,private:acl.privateVerified};},
  async pushSource(id,expected){for(const f of readdirSync(join(work,'source')))rmSync(join(work,'source',f),{force:true});for(const f of expected)writeFileSync(join(work,'source',f.name+(f.type==='JSON'?'.json':'.js')),f.source);bind(id);await clasp(['push','--force']);},compareSource:(id,v)=>compare(id,v),compareVersion:(id,n,v)=>compare(id,v,n),
  versions:id=>pages(scriptApi(id)+'/versions','versions'),
  async createVersion(id,text){bind(id);return (await clasp(['create-version',text])).versionNumber;},
  async deployments(id){return (await pages(scriptApi(id)+'/deployments','deployments')).map(d=>({deploymentId:d.deploymentId,description:d.deploymentConfig?.description}));},
  async deployVersion(id,version,existing,text){bind(id);const args=['create-deployment','--versionNumber',String(version),'--description',text];if(existing)args.push('--deploymentId',existing);const result=await clasp(args);return {id:result.deploymentId};},
  async verifyDeployment(id,deployment,version){const d=await google('GET',scriptApi(id)+'/deployments/'+encodeURIComponent(deployment.id));const web=d.entryPoints?.find(e=>e.entryPointType==='WEB_APP')?.webApp;
    if(d.deploymentConfig?.versionNumber!==version||!web?.url||web.entryPointConfig?.executeAs!=='USER_DEPLOYING'||web.entryPointConfig?.access!=='ANYONE_ANONYMOUS')throw Error('WEBAPP_CONFIGURATION_MISMATCH');deployment.endpoint=web.url;},
  async health(endpoint){const result=await broker(endpoint+'?op=health');if(!result.ok||result.result?.name!==SERVER_NAME||result.result?.fullSourceReady!==true)throw Error('HEALTH_NOT_READY');},
  async bootstrap(endpoint){const result=await broker(endpoint,{version:1,operation:'system.initialize',parameters:{},credential:token});if(!result.ok)throw Error('BOOTSTRAP_'+(result.error?.code||'FAILED'));return result.result;},
  async negativeSecurity(endpoint){for(const q of [
    {operation:'catalog.createDraft',parameters:{requestId:'negative-client'},expected:[401,403]},
    {operation:'media.getDescriptor',parameters:{assetRevisionId:'unavailable'},expected:[404]},
    {operation:'auth.whoami',parameters:{},credential:'forged.token.signature',expected:[401]},
    {operation:'auth.whoami',parameters:{},credential:token,expected:[401]}, // CI audience is bootstrap-only under16-A.
  ]){const result=await broker(endpoint,{version:1,operation:q.operation,parameters:q.parameters,...(q.credential?{credential:q.credential}:{})});if(result.ok||!q.expected.includes(result.status))throw Error('LIVE_NEGATIVE_SECURITY_FAILED');}writeFileSync(join(evidence,'LIVE_SECURITY.json'),JSON.stringify({anonymousMutationDenied:true,missingPrivateAssetDenied:true,forgedTokenDenied:true,ciAudienceRejected:true,fullE2E:false}));},
 };
 if(gas7Approval){
  const a=gas7Approval,sid=target.scriptId,did=a.deploymentId;
  if(a.scriptId!==sid||typeof did!=='string'||!/^[A-Za-z0-9_-]{1,256}$/.test(did)||
    !Number.isSafeInteger(a.previousVersion)||a.previousVersion<1||
    (a.previousVersionHash!==undefined&&!/^[a-f0-9]{64}$/.test(a.previousVersionHash))||!/^[a-f0-9]{64}$/.test(a.previousHeadHash||''))
   throw Error('GAS7_MVP_APPROVAL_INVALID');
  const readFiles=async(id,n)=>{
    const v=await google('GET',scriptApi(id)+'/content'+(n?'?versionNumber='+n:''));
    if(v.scriptId!==id||!Array.isArray(v.files))throw Error('GAS7_SOURCE_READBACK_REQUIRED');
    return v.files.map(({name,type,source})=>({name,type,source}));
  };
  const old=await readFiles(sid,a.previousVersion);
  if(a.previousVersionHash!==undefined&&sourceFingerprint(old)!==a.previousVersionHash)throw Error('GAS7_PREVIOUS_VERSION_CHANGED');
  const previousConfig=readInitialConfig(old);
  const immutable=['fullSourceVerified','ownerSubject','ownerEmail','ciAudience','androidWebAudience','projectFolderId'];
  if(!previousConfig||!immutable.every(k=>previousConfig[k]===config[k])||
    !/^[a-f0-9]{40}$/.test(previousConfig.sourceSha||'')||
    Object.keys(previousConfig).some(k=>![...immutable,'sourceSha','gas7ProvisioningDigest'].includes(k)))
   throw Error('GAS7_LEGACY_CONFIG_CONFLICT');
  const candidateFiles=files,candidateHash=sourceFingerprint(candidateFiles);
  if(a.candidateHash!==undefined&&a.candidateHash!==candidateHash)throw Error('GAS7_CANDIDATE_HASH_CHANGED');
  const readDeployment=async(id,deploymentId)=>{
    const d=await google('GET',scriptApi(id)+'/deployments/'+encodeURIComponent(deploymentId));
    const webs=(d.entryPoints||[]).filter(x=>x.entryPointType==='WEB_APP'),web=webs[0]?.webApp;
    if(d.deploymentId!==deploymentId||d.deploymentConfig?.scriptId!==id||webs.length!==1||!web||
      !Number.isSafeInteger(d.deploymentConfig?.versionNumber)||d.deploymentConfig.versionNumber<1||typeof web.url!=='string'||
      !/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(web.url))
      throw Error('GAS7_DEPLOYMENT_READBACK_REQUIRED');
    return {id:d.deploymentId,versionNumber:d.deploymentConfig?.versionNumber,
      executeAs:web.entryPointConfig?.executeAs,access:web.entryPointConfig?.access,endpoint:web.url};
  };
  const mvpAdapter={
    checkpoint,readHeadFiles:id=>readFiles(id),readVersionFiles:readFiles,readDeployment,
    versions:adapter.versions,
    // These capabilities do not exist on immutable-version resume adapters.
    ...(pin.mode==='INSTALL'?{createVersion:adapter.createVersion,pushExistingSource:adapter.pushSource}:{}),
    readWait:()=>new Promise(resolve=>setTimeout(resolve,1500)),
    async inspect(id,deploymentId){
      const p=await adapter.inspectProject(id),d=await readDeployment(id,deploymentId);
      return {scriptId:id,deploymentId:d.id,ownerVerified:p.owned===true,privateVerified:p.private===true};
    },
    ...(pin.mode==='RESUME'?{}:{async updateExistingDeployment(id,deploymentId,n,text){
      const d=await adapter.deployVersion(id,n,deploymentId,text);
      if(d.id!==deploymentId)throw Error('MVP_DEPLOYMENT_RECEIPT_CONFLICT');
    }}),
    async health(id,deploymentId){const d=await readDeployment(id,deploymentId);
      try{return await broker(d.endpoint+'?op=health');}catch{throw Error('MVP_HEALTH_READ_UNKNOWN');}},
    initialize:provisioning===null?undefined:async function(id,deploymentId,versionNumber,qualify){
      const d=await qualify();
      if(d.id!==deploymentId||d.versionNumber!==versionNumber)throw Error('GAS7_PROVISION_DEPLOYMENT_CHANGED');
      // Keep using the exact qualified endpoint and authenticated CI OWNER.
      // Refresh identity for every protected request; no additional OAuth flow.
      const current=await verifiedDeployIdentity(client,saved);
      if(current.identity.sub!==config.ownerSubject||current.identity.email!==config.ownerEmail)
       throw Error('GAS7_PROVISION_OWNER_CHANGED');
      const call=async (parameters,readOnly)=>{
       let r;
       try{r=await broker(d.endpoint,{version:1,operation:'system.initialize',parameters,credential:current.token},readOnly?30000:300000);}
       catch{throw Error(readOnly?'GAS7_COMMISSION_READ_UNKNOWN':'GAS7_COMMISSION_TRANSPORT_UNKNOWN');}
       if(!r?.ok||r.status!==200||r.result?.sourceSha!==sourceSha)
        throw Error(gas7ProvisionDiagnosticCode(r?.error?.code)||'GAS7_PROVISION_BLOCKED');
       return r.result;
      };
      let docsReadVerified=false;
      return commissionGas7({sourceSha,provisioning,initializeOwner,qualify,
       inspect:async()=>{
        // The existing protected inspect reads the fixed registry through
        // documents.get after ACL verification, before any apply or genesis.
        const observed=await awaitMvpRead(()=>call({phase:'inspect',plan:provisioning.plan},true),()=>true,
         {wait:mvpAdapter.readWait,timeoutCode:'GAS7_COMMISSION_READ_TIMEOUT'});
        if(a.manifestChange==='ADD_DOCS_V1'&&!docsReadVerified&&observed?.state==='INSPECTED'&&
           ['UNINITIALIZED','ACTIVE'].includes(observed.registryState)){
         docsReadVerified=true;checkpoint({stage:'DOCS_API_READ_VERIFIED'});
        }
        return observed;
       },
       apply:parameters=>call(parameters,false),
       bootstrap:async parameters=>{
        try{return await broker(d.endpoint,{version:1,operation:'gas7.bootstrap',parameters,credential:current.token});}
        catch{throw Error('GAS7_COMMISSION_TRANSPORT_UNKNOWN');}
       },
       newNonce:()=>randomBytes(32).toString('base64url')});
    }
  };
  await deployMvp(mvpAdapter,{candidate:{profile:'gas7-mvp-v1',sourceSha,files:candidateFiles},
    pinnedTarget:target,approval:{...a,candidateHash},installerSha});
 }else await deployCore(adapter,{fullSourceVerified:true,files,sha:sourceSha,description});
}catch(e){const raw=String(e.message||''),code=/^[A-Z0-9_: -]{1,128}$/.test(raw)?raw:'DEPLOYMENT_FAILED_REDACTED';checkpoint({stage:'BLOCKED',reason:code});console.error(code);process.exitCode=1;}
finally{delete process.env.CLASPRC_JSON;rmSync(credential,{force:true});}
