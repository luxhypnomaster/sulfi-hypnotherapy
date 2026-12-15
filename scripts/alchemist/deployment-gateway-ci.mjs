import {readGatewayRegistry} from './p22-registry-read.mjs';
import {runtime,p22,verifyRuntime,resolveApprovedRuntime,verifyProvider,configCredential,configGrants,assemble,finalize} from './p22-execution-material.mjs';
import {readSealedProfile} from './p22-sealed-profile.mjs';
import {readFileSync,writeFileSync,rmSync,mkdirSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {verifiedDeployIdentity} from './deploy-identity.mjs';
import {verifyPinnedTarget} from './deploy-target.mjs';
import {readScriptAcl} from './script-acl.mjs';
import {sourceFingerprint} from '../../server/alchemist/coordinator/deploy-dormant.mjs';
import {createGas7Broker,runP22FirstInstall,validatePlan,createMissingConfiguration,protectedGatewayError} from './deployment-gateway.mjs';
import {createProtectedRunner,createOnrezaGatewayPorts} from './deployment-gateway-ports.mjs';
const fail=c=>{throw Error(c)},check=(x,c)=>{if(!x)fail(c)};
const canon=v=>Array.isArray(v)?'['+v.map(canon).join(',')+']':v&&typeof v==='object'?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canon(v[k])).join(',')+'}':JSON.stringify(v);
const digest=v=>createHash('sha256').update(canon(v)).digest('hex');
const wait=async(n,stage)=>{if(stage)console.log('GATEWAY_PENDING='+stage+' attempt='+n);await new Promise(r=>setTimeout(r,['DELIVERY','READY'].includes(stage)?30000:Math.min(5000,1000*n)))};
const isSafeCode=c=>typeof c==='string'&&(/^GATEWAY_[A-Z_]{1,90}$/.test(c)||['COMMON_EFFECT_BUSY','GAS7_OPERATION_DENIED','GAS7_STATE_CONFLICT','GAS7_OPERATION_UNAVAILABLE','GAS7_BINDING_REQUIRED'].includes(c));
const safeCode=e=>isSafeCode(e?.message)?e.message:'GATEWAY_CI_EXTERNAL_FAILURE';
let credential;
async function requestJson(method,url,{headers={},body,attempts=method==='GET'?3:1}={}){
 for(let i=0;i<attempts;i++){
  let r;try{r=await fetch(url,{method,headers:{Accept:'application/json','Cache-Control':'no-cache',...headers,...(body===undefined?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(20000)})}catch{fail('GATEWAY_HTTP_TRANSPORT_UNKNOWN')}
  if([429,502,503,504].includes(r.status)&&i+1<attempts){await wait(i+1);continue}
  check(r.status>=200&&r.status<300,'GATEWAY_HTTP_REQUEST_NOT_CONFIRMED');
  // Compare includes file patches; keep the larger bound confined to exact GitHub compare requests.
  const limit=method==='GET'&&/^https:\/\/api\.github\.com\/repos\/luxhypnomaster\/sulfi-hypnotherapy\/compare\/[a-f0-9]{40}\.\.\.[a-f0-9]{40}$/.test(url)?16777216:1048576;
  const raw=await r.text();check(raw.length<=limit,'GATEWAY_HTTP_RESPONSE_INVALID');
  try{return JSON.parse(raw)}catch{fail('GATEWAY_HTTP_RESPONSE_INVALID')}
 }fail('GATEWAY_HTTP_READ_EXHAUSTED');
}
try{
 check(process.env.GITHUB_EVENT_NAME==='workflow_dispatch'&&process.env.GITHUB_REF==='refs/heads/main'&&process.env.GITHUB_REPOSITORY==='luxhypnomaster/sulfi-hypnotherapy'&&process.env.GITHUB_WORKFLOW_REF==='luxhypnomaster/sulfi-hypnotherapy/.github/workflows/alchemist-server-deploy.yml@refs/heads/main','GATEWAY_TRUSTED_MAIN_REQUIRED');
 const holder=process.env.GITHUB_RUN_ID,temp=process.env.RUNNER_TEMP;
 check(/^[1-9][0-9]{0,20}$/.test(holder||'')&&temp&&process.env.GAS7_GATEWAY_APPROVAL&&process.env.CLASPRC_JSON,'GATEWAY_APPROVAL_REQUIRED');
 let a=JSON.parse(process.env.GAS7_GATEWAY_APPROVAL);delete process.env.GAS7_GATEWAY_APPROVAL;
 let {plan:p,profile:x}=a;const materialMode=a.kind==='P22_GATEWAY_MATERIAL_V1';if(!materialMode)validatePlan(p);
 check(a.version===1&&a.installerSha===process.env.GITHUB_SHA,'GATEWAY_CI_PIN_CONFLICT');
 check(a.databaseBinding&&a.profile&&Object.hasOwn(a,'configurationQualification')&&Object.hasOwn(a,'resumeHolder')&&(materialMode?a.resumeHolder===null&&a.intent:!!a.provider&&!!a.gas7),'GATEWAY_APPROVAL_INCOMPLETE');
 const gh=process.env.GATEWAY_GITHUB_TOKEN,nrz=process.env.P22_ONREZA_CONFIG_TOKEN,reader=process.env.GAS7_ONREZA_READER_TOKEN;
 delete process.env.GATEWAY_GITHUB_TOKEN;delete process.env.P22_ONREZA_CONFIG_TOKEN;delete process.env.GAS7_ONREZA_READER_TOKEN;
 check(typeof gh==='string'&&gh.length>0,'GATEWAY_GIT_CREDENTIAL_REQUIRED');configCredential(reader,nrz);
 const gitRequest=async(method,url,body)=>{
  try{check(url.startsWith('https://api.github.com/repos/luxhypnomaster/sulfi-hypnotherapy/')&&['GET','PATCH'].includes(method),'GATEWAY_GIT_TARGET_DENIED');
   return await requestJson(method,url,{headers:{Authorization:'Bearer '+gh,'X-GitHub-Api-Version':'2022-11-28'},body});
  }catch(e){throw protectedGatewayError(safeCode(e));}
 };
 let resumeHolder=null,recoverClaim=false;
 // A protected full approval may authorize exactly one first-attempt run
 // number of this existing workflow. A rerun or later dispatch cannot reuse it.
 if(a.claimRecoveryRunNumber!==undefined)check(!materialMode&&a.resumeHolder!==null&&typeof a.claimRecoveryRunNumber==='string'&&/^[1-9][0-9]{0,20}$/.test(a.claimRecoveryRunNumber)&&a.claimRecoveryRunNumber===process.env.GITHUB_RUN_NUMBER&&process.env.GITHUB_RUN_ATTEMPT==='1','GATEWAY_CLAIM_RECOVERY_AUTHORIZATION_INVALID');
 if(a.resumeHolder!==null){
  check(/^[1-9][0-9]{0,20}$/.test(a.resumeHolder)&&a.resumeHolder!==holder,'GATEWAY_RESUME_HOLDER_INVALID');
  const old=await gitRequest('GET','https://api.github.com/repos/luxhypnomaster/sulfi-hypnotherapy/actions/runs/'+a.resumeHolder);
  check(String(old.id)===a.resumeHolder&&old.status==='completed'&&old.event==='workflow_dispatch'&&old.head_branch==='main'&&old.path==='.github/workflows/alchemist-server-deploy.yml'&&old.repository?.full_name==='luxhypnomaster/sulfi-hypnotherapy','GATEWAY_PRIOR_RUN_NOT_TERMINAL');resumeHolder=a.resumeHolder;
  if(a.claimRecoveryRunNumber!==undefined){check(old.conclusion==='failure'&&Number.isSafeInteger(old.run_number)&&BigInt(a.claimRecoveryRunNumber)>BigInt(old.run_number),'GATEWAY_CLAIM_RECOVERY_AUTHORIZATION_INVALID');recoverClaim=true;}
 }
 if(Object.hasOwn(a,'renewalFrom')){
  check(!materialMode&&recoverClaim===true,'GATEWAY_RENEWAL_AUTHORIZATION_INVALID');
  const old=validatePlan(a.renewalFrom),semantic=v=>Object.fromEntries(Object.entries(v).filter(([k])=>!['runtimeSha','validUntil','planDigest'].includes(k)));
  check(old.planDigest===digest(Object.fromEntries(Object.entries(old).filter(([k])=>k!=='planDigest')))&&digest(semantic(old))===digest(semantic(p))&&old.validUntil<=Date.now()&&p.validUntil>old.validUntil,'GATEWAY_RENEWAL_PLAN_CONFLICT');
 }
 credential=resolve(temp,'alchemist.clasprc.json');writeFileSync(credential,process.env.CLASPRC_JSON,{mode:0o600});delete process.env.CLASPRC_JSON;
 const root=resolve(temp,'clasp-tool/node_modules/@google/clasp/build/src/auth');
 const {FileCredentialStore}=await import(pathToFileURL(join(root,'file_credential_store.js')));
 const {getAuthorizedOAuth2Client}=await import(pathToFileURL(join(root,'auth.js')));
 const store=new FileCredentialStore(credential),saved=await store.load('default'),client=await getAuthorizedOAuth2Client(store,'default');
 await client.getAccessToken();const {identity}=await verifiedDeployIdentity(client,saved);
 const target=JSON.parse(readFileSync(new URL('../../server/alchemist/production-target.json',import.meta.url)));
 let prior;try{prior=JSON.parse(process.env.GAS7_MVP_DEPLOY_APPROVAL||'null')}catch{fail('GATEWAY_EXISTING_PROVISIONING_MATERIAL_MISSING')}
 const g=materialMode?{scriptId:target.scriptId,deploymentId:prior?.deploymentId,version:runtime.version,sourceSha:runtime.sourceSha,fingerprint:runtime.fingerprint,aclReadback:prior?.aclReadback}:a.gas7,api='https://script.googleapis.com/v1/projects/'+target.scriptId;
 check(g.scriptId===target.scriptId&&Number.isSafeInteger(g.version)&&g.version>0&&/^[a-f0-9]{64}$/.test(g.fingerprint)&&typeof g.deploymentId==='string'&&g.deploymentId.length>0,'GATEWAY_GAS7_PIN_INVALID');
 const expectedRuntime=resolveApprovedRuntime(g,prior,materialMode);
 const project=(await client.request({url:api})).data;verifyPinnedTarget(target,project,identity.email);
 try{const acl=await readScriptAcl(client,target.scriptId,identity.email);check(acl.privateVerified===true&&acl.ownerOnly===true,'GATEWAY_SCRIPT_ACL_DENIED')}
 catch(e){
  const v=g.aclReadback,at=Date.parse(v?.checkedAt||''),now=Date.now();
  check(e?.response?.status===403&&e?.response?.data?.error?.errors?.[0]?.reason==='appNotAuthorizedToFile'&&v?.scriptId===target.scriptId&&v.ownerSubject===identity.sub&&v.ownerOnly===true&&v.privateVerified===true&&v.completePermissions===true&&v.permissionCount===1&&Number.isFinite(at)&&at<=now&&now-at<=86400000,'GATEWAY_SCRIPT_ACL_DENIED');
 }
 const d=(await client.request({url:api+'/deployments/'+encodeURIComponent(g.deploymentId)})).data,web=d.entryPoints?.find(v=>v.entryPointType==='WEB_APP')?.webApp;
 check(d.deploymentId===g.deploymentId&&d.deploymentConfig?.versionNumber===g.version&&web?.url===x.endpoint&&web.entryPointConfig?.executeAs==='USER_DEPLOYING'&&web.entryPointConfig?.access==='ANYONE_ANONYMOUS','GATEWAY_GAS7_ACTIVE_VERSION_CONFLICT');
 const head=(await client.request({url:api+'/content'})).data,ver=(await client.request({url:api+'/content',params:{versionNumber:g.version}})).data;
 check(sourceFingerprint(head.files)===g.fingerprint&&sourceFingerprint(ver.files)===g.fingerprint,'GATEWAY_GAS7_FINGERPRINT_CONFLICT');
 const initial=ver.files.find(f=>f.name==='InitialConfig'&&f.type==='SERVER_JS'),match=/^var AlchemistInitialConfig=(\{[^\r\n]*\});\s*$/.exec(initial?.source||'');
 check(match,'GATEWAY_GAS7_RUNTIME_CONFLICT');const initialConfig=JSON.parse(match[1]);
 verifyRuntime({version:g.version,sourceSha:initialConfig.sourceSha,fingerprint:sourceFingerprint(ver.files),headFingerprint:sourceFingerprint(head.files),provisioningDigest:initialConfig.gas7ProvisioningDigest},expectedRuntime);
 check(g.sourceSha===expectedRuntime.sourceSha&&g.fingerprint===expectedRuntime.fingerprint&&initialConfig.ownerSubject===identity.sub,'GATEWAY_V13_PIN_CONFLICT');
 const sealed=await readSealedProfile({client,identity,initialConfig,approvalRaw:process.env.GAS7_MVP_DEPLOY_APPROVAL,readerToken:reader,expectedRuntime});delete process.env.GAS7_MVP_DEPLOY_APPROVAL;
 if(materialMode&&a.provider===undefined)a.provider=sealed.provider;
 check(digest(a.provider)===digest(sealed.provider),'GATEWAY_SEALED_PROVIDER_CONFLICT');
 if(materialMode){
  const doc=(await client.request({method:'GET',url:'https://docs.googleapis.com/v1/documents/1CoUcj9w8ckWN7CvphAKUH0Zi-PTUhk7G7zoyQuH0jN4'})).data;
  const registry=readGatewayRegistry(doc);
  const draft=assemble({installerSha:a.installerSha,sealedPlan:sealed.plan,identity,registry,gas7:g,provider:a.provider,databaseBinding:a.databaseBinding,profile:a.profile,intent:a.intent,digest});
  a=finalize(draft,a.preflightQualification,a.configurationQualification,digest);p=a.plan;x=a.profile;
 }
 validatePlan(p);check(p.runtimeSha===expectedRuntime.sourceSha&&p.sourceSha===p22.sourceSha&&p.appSha===p22.appSha&&p.planDigest===digest(Object.fromEntries(Object.entries(p).filter(([k])=>k!=='planDigest')))&&p.profileDigest===digest(x),'GATEWAY_CI_PIN_CONFLICT');
 const gas7Broker={endpoint:x.endpoint,ownerToken:async()=>{const v=await verifiedDeployIdentity(client,saved);check(v.identity.sub===identity.sub,'GATEWAY_OWNER_IDENTITY_CHANGED');return v.token}};
 const gas7=createGas7Broker(gas7Broker);
 const providerRequest=(method,path,body)=>{
  check(/^\/v1\//.test(path)&&method==='GET'&&body===undefined,'GATEWAY_PROVIDER_TARGET_DENIED');
  const key=path.startsWith('/v1/kaiki/')||path.includes('/config')?nrz:reader;
  return requestJson(method,'https://api.onreza.ru'+path,{headers:{'X-API-Key':key},body});
 };
 // Check actual effective token metadata and source before entering the
 // mutating runner. No GET-success inference of env.write.
 const serviceList=await providerRequest('GET','/v1/projects/'+p22.projectId+'/services');const services=serviceList?.services?.filter(s=>s.serviceId===p22.serviceId);check(services?.length===1,'GATEWAY_PROVIDER_SOURCE_CONFLICT');verifyProvider(services[0],sealed.provider);
 const configGet=(path)=>requestJson('GET','https://api.onreza.ru'+path,{headers:{'X-API-Key':nrz}});
 const projectInfo=await configGet('/v1/projects/'+p22.projectId+'?serviceId='+p22.serviceId);check((projectInfo?.id===p22.projectId||projectInfo?.productId===p22.projectId)&&projectInfo.autoDeployEnabled===true,'GATEWAY_PROVIDER_AUTO_CONFLICT');
 configGrants(await configGet('/v1/workspaces/?limit=100'),projectInfo.workspaceId);
 const readyRequest=async url=>{
  check(url==='https://protocol22-staging-protokol22.onreza.app/readyz','GATEWAY_READY_TARGET_DENIED');
  const r=await fetch(url,{method:'GET',redirect:'error',signal:AbortSignal.timeout(15000),headers:{'Cache-Control':'no-cache'}});
  if(![200,503].includes(r.status))fail('GATEWAY_READY_HTTP_UNKNOWN');
  const raw=await r.text();check(raw.length<=4096,'GATEWAY_READY_RESPONSE_INVALID');return {status:r.status,body:JSON.parse(raw)};
 };
 const candidateRoot='https://api.github.com/repos/luxhypnomaster/sulfi-hypnotherapy';
 const sourcePin=await gitRequest('GET',candidateRoot+'/contents/SOURCE_PIN.json?ref='+p.sourceSha);
 check(sourcePin?.encoding==='base64'&&typeof sourcePin.content==='string','GATEWAY_P22_SOURCE_PIN_UNKNOWN');
 const pin=JSON.parse(Buffer.from(sourcePin.content,'base64').toString('utf8'));
 check(pin.mvpStage===1&&pin.sourceSHA===p.appSha&&pin.runtimeFiles&&typeof pin.runtimeFiles==='object'&&!Array.isArray(pin.runtimeFiles)&&Object.keys(pin.runtimeFiles).length>0,'GATEWAY_P22_SOURCE_PIN_CONFLICT');
 const approved={...a,gas7Broker,ownerSubject:identity.sub,googleWebAudience:sealed.plan.profile.googleAudience};
 // The new material form is a fresh first-install handoff. Validate actual
 // protected DB/profile/config and the exact missing-only snapshot BEFORE
 // creating any durable gateway plan or lease. Existing full-approval
 // re-entry semantics are unchanged. Read only; no simulated permit.
 if(materialMode){
  const ports=createOnrezaGatewayPorts({approval:approved,request:providerRequest,digest,protectedStatus:async()=>fail('GATEWAY_PREFLIGHT_READ_ONLY')});
  const configuration=createMissingConfiguration(ports);
  check(await configuration.read(p)==='COMPLETE','GATEWAY_CONFIG_NOT_PREPARED');
 }
 const result=await createProtectedRunner({approval:approved,holder,gas7,github:{request:gitRequest},providerRequest,readyRequest,digest,runP22FirstInstall,wait,readAttempts:90,resumeHolder,recoverClaim,progress:s=>console.log('GATEWAY_PROGRESS='+s)}).run();
 const evidence=join(temp,'alchemist-evidence');mkdirSync(evidence,{recursive:true,mode:0o700});
 writeFileSync(join(evidence,'P22_GATEWAY.json'),JSON.stringify(result),{mode:0o600});
 console.log('GATEWAY_READY='+result.sourceSha);
}catch(e){const code=safeCode(e),effectCode=isSafeCode(e?.effectCode)?e.effectCode:undefined;
 console.error(code);if(effectCode&&effectCode!==code)console.error('GATEWAY_EFFECT_ERROR='+effectCode);
 // Reuse the existing protected run evidence artifact even on failure.
 try{const temp=process.env.RUNNER_TEMP;if(temp){const evidence=join(temp,'alchemist-evidence');mkdirSync(evidence,{recursive:true,mode:0o700});writeFileSync(join(evidence,'P22_GATEWAY.json'),JSON.stringify({state:'BLOCKED',code,...(effectCode?{effectCode}:{})}),{mode:0o600});}}catch{/* no raw filesystem error */}
 process.exitCode=78}
finally{delete process.env.CLASPRC_JSON;delete process.env.GAS7_MVP_DEPLOY_APPROVAL;if(credential)rmSync(credential,{force:true})}
