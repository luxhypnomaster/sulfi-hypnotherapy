import {readFileSync,writeFileSync,rmSync,mkdirSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {verifiedDeployIdentity} from './deploy-identity.mjs';
import {verifyPinnedTarget} from './deploy-target.mjs';
import {readScriptAcl} from './script-acl.mjs';
import {sourceFingerprint} from '../../server/alchemist/coordinator/deploy-dormant.mjs';
import {createGas7Broker,runP22FirstInstall,validatePlan} from './deployment-gateway.mjs';
import {createProtectedRunner} from './deployment-gateway-ports.mjs';
const fail=c=>{throw Error(c)},check=(x,c)=>{if(!x)fail(c)};
const canon=v=>Array.isArray(v)?'['+v.map(canon).join(',')+']':v&&typeof v==='object'?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canon(v[k])).join(',')+'}':JSON.stringify(v);
const digest=v=>createHash('sha256').update(canon(v)).digest('hex');
const wait=async n=>new Promise(r=>setTimeout(r,Math.min(5000,1000*n)));
const safeCode=e=>/^GATEWAY_[A-Z_]{1,90}$/.test(e?.message||'')?e.message:'GATEWAY_CI_EXTERNAL_FAILURE';
let credential;
async function requestJson(method,url,{headers={},body,attempts=method==='GET'?3:1}={}){
 for(let i=0;i<attempts;i++){
  let r;try{r=await fetch(url,{method,headers:{Accept:'application/json','Cache-Control':'no-cache',...headers,...(body===undefined?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(20000)})}catch{fail('GATEWAY_HTTP_TRANSPORT_UNKNOWN')}
  if([429,502,503,504].includes(r.status)&&i+1<attempts){await wait(i+1);continue}
  check(r.status>=200&&r.status<300,'GATEWAY_HTTP_REQUEST_NOT_CONFIRMED');
  const raw=await r.text();check(raw.length<=1048576,'GATEWAY_HTTP_RESPONSE_INVALID');
  try{return JSON.parse(raw)}catch{fail('GATEWAY_HTTP_RESPONSE_INVALID')}
 }fail('GATEWAY_HTTP_READ_EXHAUSTED');
}
try{
 check(process.env.GITHUB_EVENT_NAME==='workflow_dispatch'&&process.env.GITHUB_REF==='refs/heads/main'&&process.env.GITHUB_REPOSITORY==='luxhypnomaster/sulfi-hypnotherapy'&&process.env.GITHUB_WORKFLOW_REF==='luxhypnomaster/sulfi-hypnotherapy/.github/workflows/alchemist-server-deploy.yml@refs/heads/main','GATEWAY_TRUSTED_MAIN_REQUIRED');
 const holder=process.env.GITHUB_RUN_ID,temp=process.env.RUNNER_TEMP;
 check(/^[1-9][0-9]{0,20}$/.test(holder||'')&&temp&&process.env.GAS7_GATEWAY_APPROVAL&&process.env.CLASPRC_JSON,'GATEWAY_APPROVAL_REQUIRED');
 const a=JSON.parse(process.env.GAS7_GATEWAY_APPROVAL);delete process.env.GAS7_GATEWAY_APPROVAL;
 const {plan:p,profile:x}=a;validatePlan(p);
 check(a.version===1&&a.installerSha===process.env.GITHUB_SHA&&p.runtimeSha===a.gas7?.sourceSha&&p.planDigest===digest(Object.fromEntries(Object.entries(p).filter(([k])=>k!=='planDigest')))&&p.profileDigest===digest(x),'GATEWAY_CI_PIN_CONFLICT');
 check(a.provider&&a.databaseBinding&&a.gas7&&a.profile&&Object.hasOwn(a,'configurationQualification')&&Object.hasOwn(a,'resumeHolder'),'GATEWAY_APPROVAL_INCOMPLETE');
 const gh=process.env.GATEWAY_GITHUB_TOKEN,nrz=process.env.P22_ONREZA_CONFIG_TOKEN,reader=process.env.GAS7_ONREZA_READER_TOKEN;
 delete process.env.GATEWAY_GITHUB_TOKEN;delete process.env.P22_ONREZA_CONFIG_TOKEN;delete process.env.GAS7_ONREZA_READER_TOKEN;
 check(typeof gh==='string'&&gh.length>0&&/^nrz_[A-Za-z0-9]{32}$/.test(nrz||'')&&/^nrz_[A-Za-z0-9]{32}$/.test(reader||'')&&nrz!==reader,'GATEWAY_EXISTING_CREDENTIAL_BINDINGS_REQUIRED');
 const gitRequest=(method,url,body)=>{
  check(url.startsWith('https://api.github.com/repos/luxhypnomaster/sulfi-hypnotherapy/')&&['GET','PATCH'].includes(method),'GATEWAY_GIT_TARGET_DENIED');
  return requestJson(method,url,{headers:{Authorization:'Bearer '+gh,'X-GitHub-Api-Version':'2022-11-28'},body});
 };
 let resumeHolder=null;
 if(a.resumeHolder!==null){
  check(/^[1-9][0-9]{0,20}$/.test(a.resumeHolder)&&a.resumeHolder!==holder,'GATEWAY_RESUME_HOLDER_INVALID');
  const old=await gitRequest('GET','https://api.github.com/repos/luxhypnomaster/sulfi-hypnotherapy/actions/runs/'+a.resumeHolder);
  check(String(old.id)===a.resumeHolder&&old.status==='completed'&&old.event==='workflow_dispatch'&&old.head_branch==='main'&&old.path==='.github/workflows/alchemist-server-deploy.yml'&&old.repository?.full_name==='luxhypnomaster/sulfi-hypnotherapy','GATEWAY_PRIOR_RUN_NOT_TERMINAL');resumeHolder=a.resumeHolder;
 }
 credential=resolve(temp,'alchemist.clasprc.json');writeFileSync(credential,process.env.CLASPRC_JSON,{mode:0o600});delete process.env.CLASPRC_JSON;
 const root=resolve(temp,'clasp-tool/node_modules/@google/clasp/build/src/auth');
 const {FileCredentialStore}=await import(pathToFileURL(join(root,'file_credential_store.js')));
 const {getAuthorizedOAuth2Client}=await import(pathToFileURL(join(root,'auth.js')));
 const store=new FileCredentialStore(credential),saved=await store.load('default'),client=await getAuthorizedOAuth2Client(store,'default');
 await client.getAccessToken();const {identity}=await verifiedDeployIdentity(client,saved);
 const target=JSON.parse(readFileSync(new URL('../../server/alchemist/production-target.json',import.meta.url)));
 const g=a.gas7,api='https://script.googleapis.com/v1/projects/'+target.scriptId;
 check(g.scriptId===target.scriptId&&Number.isSafeInteger(g.version)&&g.version>0&&/^[a-f0-9]{64}$/.test(g.fingerprint)&&typeof g.deploymentId==='string'&&g.deploymentId.length>0,'GATEWAY_GAS7_PIN_INVALID');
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
 check(match&&JSON.parse(match[1]).sourceSha===p.runtimeSha,'GATEWAY_GAS7_RUNTIME_CONFLICT');
 const gas7Broker={endpoint:x.endpoint,ownerToken:async()=>{const v=await verifiedDeployIdentity(client,saved);check(v.identity.sub===identity.sub,'GATEWAY_OWNER_IDENTITY_CHANGED');return v.token}};
 const gas7=createGas7Broker(gas7Broker);
 const providerRequest=(method,path,body)=>{
  check(/^\/v1\//.test(path)&&['GET','PUT'].includes(method),'GATEWAY_PROVIDER_TARGET_DENIED');
  const key=method==='PUT'||path.startsWith('/v1/kaiki/')||path.includes('/config')?nrz:reader;
  return requestJson(method,'https://api.onreza.ru'+path,{headers:{'X-API-Key':key},body});
 };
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
 check(pin.sourceSHA===p.appSha&&pin.runtimeFiles&&typeof pin.runtimeFiles==='object'&&!Array.isArray(pin.runtimeFiles)&&Object.keys(pin.runtimeFiles).length>0,'GATEWAY_P22_SOURCE_PIN_CONFLICT');
 const approved={...a,gas7Broker,ownerSubject:identity.sub};
 const result=await createProtectedRunner({approval:approved,holder,gas7,github:{request:gitRequest},providerRequest,readyRequest,digest,runP22FirstInstall,wait,readAttempts:90,resumeHolder}).run();
 const evidence=join(temp,'alchemist-evidence');mkdirSync(evidence,{recursive:true,mode:0o700});
 writeFileSync(join(evidence,'P22_GATEWAY.json'),JSON.stringify(result),{mode:0o600});
 console.log('GATEWAY_READY='+result.sourceSha);
}catch(e){console.error(safeCode(e));process.exitCode=78}
finally{delete process.env.CLASPRC_JSON;if(credential)rmSync(credential,{force:true})}
