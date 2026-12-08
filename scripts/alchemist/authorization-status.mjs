// Read-only, manual trusted-main inspection. Never exposes token/subject/email.
import {readFileSync,writeFileSync,mkdirSync,rmSync} from 'node:fs';
import {createHash} from 'node:crypto';
// Same canonical fingerprint as coordinator/deploy-dormant.mjs in accepted GAS7.
const fail=code=>{throw Error(code);};
const id=s=>typeof s==='string'&&/^[A-Za-z0-9_-]{1,256}$/.test(s);
const canonical=x=>Array.isArray(x)?x.map(canonical):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):x;
function sourceFingerprint(files){
  if(!Array.isArray(files)||files.length<1)fail('SOURCE_INVALID');
  const seen=new Set(),normalized=files.map(f=>{
    if(!f||!id(f.name)||seen.has(f.name)||!['SERVER_JS','JSON','HTML'].includes(f.type)||typeof f.source!=='string')fail('SOURCE_INVALID');
    seen.add(f.name);
    return {name:f.name,type:f.type,source:f.type==='JSON'?canonical(JSON.parse(f.source)):f.source};
  }).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
  return createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {verifiedDeployIdentity} from './deploy-identity.mjs';
import {verifyPinnedTarget} from './deploy-target.mjs';
import {readScriptAcl} from './script-acl.mjs';
if(process.env.GITHUB_EVENT_NAME!=='workflow_dispatch'||process.env.GITHUB_REF!=='refs/heads/main'||process.env.GITHUB_REPOSITORY!=='luxhypnomaster/sulfi-hypnotherapy')throw Error('TRUSTED_MAIN_REQUIRED');
const temp=process.env.RUNNER_TEMP;if(!temp)throw Error('RUNNER_TEMP_REQUIRED');
const file=resolve(temp,'alchemist-status.clasprc.json'),out=resolve(temp,'alchemist-authorization-status');
mkdirSync(out,{recursive:true,mode:0o700});
const result={task:'16-A',checkedAt:new Date().toISOString(),readOnly:true,claspOwnerVerified:false,physicalTwoPhoneQa:'NOT_RUN'};
try{
 if(!process.env.CLASPRC_JSON)throw Error('REPOSITORY_SECRET_MISSING');
 JSON.parse(process.env.CLASPRC_JSON);writeFileSync(file,process.env.CLASPRC_JSON,{mode:0o600});delete process.env.CLASPRC_JSON;
 const base=resolve(temp,'clasp-tool/node_modules/@google/clasp/build/src');
 const {FileCredentialStore}=await import(pathToFileURL(join(base,'auth/file_credential_store.js')));
 const {getAuthorizedOAuth2Client}=await import(pathToFileURL(join(base,'auth/auth.js')));
 const store=new FileCredentialStore(file),saved=await store.load('default'),client=await getAuthorizedOAuth2Client(store,'default');
 await client.getAccessToken();const {token,identity}=await verifiedDeployIdentity(client,saved);result.claspOwnerVerified=true;
 const target=JSON.parse(readFileSync('server/alchemist/production-target.json'));
 const project=(await client.request({url:'https://script.googleapis.com/v1/projects/'+target.scriptId})).data;
 verifyPinnedTarget(target,project,identity.email);result.existingProjectVerified=true;
 try{result.scriptAcl=await readScriptAcl(client,target.scriptId,identity.email);}catch{result.scriptAcl={readable:false,privateVerified:false,reason:'DRIVE_FILE_SCOPE_OR_READ_UNAVAILABLE'};}

 const publicConfig=JSON.parse(readFileSync('server/alchemist/android-oauth-public.json'));
 const endpoint=process.env.ALCHEMIST_API;
 if(!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(endpoint||''))throw Error('PINNED_ENDPOINT_REQUIRED');
 const deployments=(await client.request({url:'https://script.googleapis.com/v1/projects/'+target.scriptId+'/deployments'})).data.deployments||[];
 if(!deployments.some(d=>d.entryPoints?.some(e=>e.webApp?.url===endpoint)))throw Error('DEPLOYMENT_ENDPOINT_MISMATCH');

 // G2 readback is strictly read-only; the current deployed immutable version
 // is the rollback source. Never persist or print any retrieved source/config.
 const g2={state:'BLOCKED',rollbackVersionReadable:false,rollbackHeadRecoverableFromVersion:false,
   privateAclVerified:result.scriptAcl?.privateVerified===true,triggerInventoryVerified:false,
   exclusiveWriterVerified:false,protectedRollbackVerified:false,propertiesReadback:'NOT_AVAILABLE'};
 result.g2=g2;
 try{
  const api='https://script.googleapis.com/v1/projects/'+encodeURIComponent(target.scriptId);
  async function get(path,params){
   try{return (await client.request({method:'GET',url:api+path,...(params?{params}:{})})).data;}
   catch(e){const n=e.response?.status;throw Error('G2_SCRIPT_READ_'+(Number.isInteger(n)&&n>=400&&n<=599?n:'FAILED'));}
  }
  const matches=deployments.filter(d=>d.entryPoints?.some(e=>e.webApp?.url===endpoint));
  if(matches.length!==1||!id(matches[0].deploymentId))throw Error('G2_DEPLOYMENT_AMBIGUOUS');
  const deploymentId=matches[0].deploymentId;
  async function deployment(){
   const d=await get('/deployments/'+encodeURIComponent(deploymentId));
   const webs=(d.entryPoints||[]).filter(e=>e.entryPointType==='WEB_APP'&&e.webApp?.url===endpoint);
   const v=d.deploymentConfig?.versionNumber;
   if(d.deploymentId!==deploymentId||d.deploymentConfig?.scriptId!==target.scriptId||
      !Number.isSafeInteger(v)||v<1||webs.length!==1||
      webs[0].webApp.entryPointConfig?.executeAs!=='USER_DEPLOYING'||
      webs[0].webApp.entryPointConfig?.access!=='ANYONE_ANONYMOUS')throw Error('G2_DEPLOYMENT_READBACK_MISMATCH');
   return v;
  }
  const previousVersion=await deployment();
  async function files(versionNumber){
   const r=await get('/content',versionNumber===undefined?undefined:{versionNumber});
   if(r.scriptId!==target.scriptId||!Array.isArray(r.files))throw Error('G2_CONTENT_TARGET_MISMATCH');
   return r.files.map(({name,type,source})=>({name,type,source}));
  }
  const head=await files(),previous=await files(previousVersion);
  const previousHeadHash=sourceFingerprint(head),previousVersionHash=sourceFingerprint(previous);
  const version=await get('/versions/'+previousVersion);
  if(version.scriptId!==target.scriptId||version.versionNumber!==previousVersion)throw Error('G2_VERSION_READBACK_MISMATCH');
  const configFiles=previous.filter(f=>f.name==='InitialConfig'&&f.type==='SERVER_JS');
  const match=configFiles.length===1?/^var AlchemistInitialConfig=(\{[^\r\n]*\});\s*$/.exec(configFiles[0].source):null;
  let cfg=null;try{cfg=match?JSON.parse(match[1]):null;}catch{}
  const fields=['fullSourceVerified','ownerSubject','ownerEmail','ciAudience','androidWebAudience','projectFolderId','sourceSha','gas7ProvisioningDigest'];
  const expectedAudience=process.env.GOOGLE_WEB_CLIENT_ID;
  const legacyConfigVerified=!!cfg&&Object.keys(cfg).every(k=>fields.includes(k))&&
   cfg.fullSourceVerified===true&&cfg.ownerSubject===identity.sub&&cfg.ownerEmail===identity.email&&
   cfg.ciAudience===saved.client_id&&!!expectedAudience&&expectedAudience===publicConfig.webClientId&&
   cfg.androidWebAudience===expectedAudience&&cfg.projectFolderId==='1b-FP_emjwE5LpTyx4TFzkbzlffEE7pLl'&&/^[a-f0-9]{40}$/.test(cfg.sourceSha||'');
  // Recheck target/version/HEAD after readback. This is observation, not an
  // exclusive-writer attestation or permission to mutate.
  if(await deployment()!==previousVersion||sourceFingerprint(await files())!==previousHeadHash)
   throw Error('G2_READBACK_CHANGED');
  Object.assign(g2,{state:'READBACK_VERIFIED',scriptId:target.scriptId,deploymentId,previousVersion,
   previousHeadHash,previousVersionHash,rollbackVersionReadable:true,
   rollbackHeadRecoverableFromVersion:previousHeadHash===previousVersionHash,
   legacyConfigVerified,declaredPreviousSourceSha:legacyConfigVerified?cfg.sourceSha:null,
   ownerVerified:true,ciAudienceVerified:legacyConfigVerified,androidAudienceVerified:legacyConfigVerified,
   runId:/^[0-9]{1,20}$/.test(process.env.GITHUB_RUN_ID||'')?process.env.GITHUB_RUN_ID:null,
   inspectionSourceSha:/^[a-f0-9]{40}$/.test(process.env.GITHUB_SHA||'')?process.env.GITHUB_SHA:null});
  if(!legacyConfigVerified){g2.state='READBACK_VERIFIED_CONFIG_BLOCKED';process.exitCode=1;}
 }catch(e){const msg=String(e.message||'');g2.blocker=/^(G2_[A-Z0-9_]{1,80}|SOURCE_INVALID)$/.test(msg)?msg:'G2_READBACK_FAILED_REDACTED';process.exitCode=1;}

 async function broker(body){let response=await fetch(endpoint+(body?'':'?op=health'),{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined,redirect:'manual',signal:AbortSignal.timeout(300000)});
  for(let n=0;[302,303].includes(response.status);n++){const u=new URL(response.headers.get('location'));if(n>=3||u.protocol!=='https:'||u.host!=='script.googleusercontent.com'||u.username||u.password)throw Error('UNEXPECTED_CONTENT_REDIRECT');response=await fetch(u,{redirect:'manual',signal:AbortSignal.timeout(300000)});}
  if(response.status!==200||!response.headers.get('content-type')?.includes('application/json'))throw Error('RUNTIME_NOT_JSON');return response.json();}
 const health=await broker();result.runtimeHealthVerified=health.ok===true&&health.result?.name===target.name;
 if(!result.runtimeHealthVerified)throw Error('RUNTIME_HEALTH_FAILED');
 result.webAudienceConfigured=health.result.webClientId===publicConfig.webClientId;result.authorizationPolicyVersion=health.result.authorizationPolicyVersion||null;
 const status=await broker({version:1,operation:'system.authorizationStatus',parameters:{},credential:token});
 if(!status.ok){result.serverTwoAccountCheck='PENDING_SERVER_UPDATE';result.statusErrorCode=/^[A-Z_]{1,80}$/.test(status.error?.code||'')?status.error.code:'STATUS_UNAVAILABLE';}
 else {const p=status.result;result.serverProof={policyVersion:p.policyVersion,sourceSha:p.sourceSha,webClientId:p.webClientId,master:p.master?{role:'MASTER',verified:p.master.verified===true,at:/^[0-9TZ:.-]{20,35}$/.test(p.master.at||'')?p.master.at:null}:null,client:p.client?{role:'CLIENT',verified:p.client.verified===true,at:/^[0-9TZ:.-]{20,35}$/.test(p.client.at||'')?p.client.at:null}:null,distinctAccounts:p.distinctAccounts,serverTwoAccountRoleCheck:p.serverTwoAccountRoleCheck,serverTwoAccountCheck:p.serverTwoAccountCheck,physicalTwoPhoneQa:'NOT_RUN'};result.serverTwoAccountCheck=p.serverTwoAccountCheck;}
 console.log('CLASP_OWNER_VERIFIED; READ_ONLY; SERVER_TWO_ACCOUNT_CHECK='+result.serverTwoAccountCheck);
}catch(e){const message=String(e.message||'');result.blocker=/^[A-Z0-9_]{1,96}$/.test(message)?message:'READ_ONLY_STATUS_FAILED_REDACTED';console.error(result.blocker);process.exitCode=1;}
finally{console.log('AUTHORIZATION_STATUS_16A='+JSON.stringify(result));writeFileSync(join(out,'AUTHORIZATION_STATUS_16A.json'),JSON.stringify(result,null,2),{mode:0o600});rmSync(file,{force:true});delete process.env.CLASPRC_JSON;}
