import {runtime,verifyRuntime} from './p22-execution-material.mjs';
import {readSealedProfile} from './p22-sealed-profile.mjs';
import {readFileSync,writeFileSync,mkdirSync,rmSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {verifiedDeployIdentity} from './deploy-identity.mjs';
import {verifyPinnedTarget} from './deploy-target.mjs';
import {readScriptAcl} from './script-acl.mjs';
import {sourceFingerprint,readInitialConfig} from '../../server/alchemist/coordinator/deploy-dormant.mjs';
import {createReadTransport,diagnose} from './p22-preflight.mjs';
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const wait=n=>new Promise(r=>setTimeout(r,1000*n));
const registryId='1CoUcj9w8ckWN7CvphAKUH0Zi-PTUhk7G7zoyQuH0jN4';
const env=Object.fromEntries(['CLASPRC_JSON','GAS7_MVP_DEPLOY_APPROVAL','GAS7_GATEWAY_APPROVAL','GAS7_ONREZA_READER_TOKEN','P22_ONREZA_CONFIG_TOKEN','GOOGLE_WEB_CLIENT_ID'].map(k=>[k,process.env[k]]));
for(const k of Object.keys(env))delete process.env[k];
const temp=process.env.RUNNER_TEMP,credential=temp?resolve(temp,'alchemist-preflight.clasprc.json'):null;
// Only fixed Google GET routes; OAuth refresh is the existing legitimate
// identity mechanism, not a deployment/secret/registry write.
async function inspectGoogle(){
 const out={owner:'UNAVAILABLE',activeRuntime:'UNAVAILABLE',scriptAcl:'UNAVAILABLE',registry:'UNAVAILABLE'};
 if(!credential||!env.CLASPRC_JSON)return out;
 try{
  writeFileSync(credential,env.CLASPRC_JSON,{mode:0o600,flag:'wx'});
  const root=resolve(temp,'clasp-tool/node_modules/@google/clasp/build/src/auth');
  const {FileCredentialStore}=await import(pathToFileURL(join(root,'file_credential_store.js')));
  const {getAuthorizedOAuth2Client}=await import(pathToFileURL(join(root,'auth.js')));
  const store=new FileCredentialStore(credential),saved=await store.load('default'),client=await getAuthorizedOAuth2Client(store,'default');
  let identity;
  try{await client.getAccessToken();({identity}=await verifiedDeployIdentity(client,saved));out.owner='MATCH';out.ownerSubject=identity.sub}catch{out.owner='DENIED';return out}
  const target=JSON.parse(readFileSync(new URL('../../server/alchemist/production-target.json',import.meta.url)));
  const api='https://script.googleapis.com/v1/projects/'+target.scriptId;
  const get=async(url,params)=> (await client.request({method:'GET',url,params,retry:false})).data;
  try{
   verifyPinnedTarget(target,await get(api),identity.email);
   const v=await get(api+'/content',{versionNumber:runtime.version}),c=readInitialConfig(v.files);
   const deployments=[];let pageToken,complete=false;const seen=new Set();
   for(let i=0;i<10;i++){
    const d=await get(api+'/deployments',{pageSize:50,...(pageToken?{pageToken}:{})});
    if(!Array.isArray(d.deployments))throw Error('BAD_DEPLOYMENT_LIST');
    deployments.push(...d.deployments);pageToken=d.nextPageToken;
    if(!pageToken){complete=true;break}if(seen.has(pageToken))break;seen.add(pageToken);
   }
   const live=deployments.filter(d=>d.deploymentConfig?.versionNumber===runtime.version&&d.entryPoints?.some(e=>e.entryPointType==='WEB_APP'&&e.webApp?.entryPointConfig?.executeAs==='USER_DEPLOYING'&&e.webApp?.entryPointConfig?.access==='ANYONE_ANONYMOUS'));
   let old;try{old=JSON.parse(env.GAS7_MVP_DEPLOY_APPROVAL||'null')}catch{}
   const selected=old?.deploymentId?live.filter(d=>d.deploymentId===old.deploymentId):live;
   // Without a prior approved deployment ID, report matching immutable
   // version and unambiguous deployed web app, not an arbitrary endpoint.
   const head=await get(api+'/content');
   try{verifyRuntime({version:selected[0]?.deploymentConfig?.versionNumber,sourceSha:c?.sourceSha,fingerprint:sourceFingerprint(v.files),headFingerprint:sourceFingerprint(head.files),provisioningDigest:c?.gas7ProvisioningDigest});out.activeRuntime=complete&&selected.length===1&&c.ownerSubject===identity.sub?'V12_MATCH':'CONFLICT'}catch{out.activeRuntime='CONFLICT'}
   if(out.activeRuntime==='V12_MATCH'){try{out.sealedProvider=(await readSealedProfile({client,identity,initialConfig:c,approvalRaw:env.GAS7_MVP_DEPLOY_APPROVAL,readerToken:env.GAS7_ONREZA_READER_TOKEN})).provider}catch(e){out.sealedProviderState=e?.message==='GATEWAY_SEALED_ROOT_NOT_REPOSITORY'?'ROOT_CONFLICT':e?.message==='GATEWAY_V12_SEAL_CONFLICT'?'SEAL_CONFLICT':'UNVERIFIED'}}
  }catch{out.activeRuntime='UNAVAILABLE'}
  try{const a=await readScriptAcl(client,target.scriptId,identity.email);out.scriptAcl=a.privateVerified===true&&a.ownerOnly===true?'MATCH':'CONFLICT'}catch{out.scriptAcl='UNAVAILABLE'}
  try{
   const d=await get('https://docs.googleapis.com/v1/documents/'+registryId);
   if(d.documentId!==registryId||!Array.isArray(d.body?.content))throw Error('BAD_REGISTRY');
   const parts=d.body.content.filter((e,i)=>!(i===0&&e.sectionBreak));
   if(parts.length!==1||!Array.isArray(parts[0].paragraph?.elements)||parts[0].paragraph.elements.some(e=>typeof e.textRun?.content!=='string'))throw Error('BAD_REGISTRY_LAYOUT');
   const raw=parts[0].paragraph.elements.map(e=>e.textRun.content).join('');
   if(!raw.endsWith('\n')||raw.slice(0,-1).includes('\n')||raw.length>131073)throw Error('BAD_REGISTRY_LAYOUT');
   const record=JSON.parse(raw),owners=record.authority?.accounts?.filter(a=>a.role==='OWNER');
   out.registry=record.state==='ACTIVE'&&record.version===1&&owners?.length===1&&owners[0].subject===identity.sub&&owners[0].blocked===false?'MATCH':'CONFLICT';
  }catch{out.registry='UNAVAILABLE'}
  return out;
 }catch{return out}
 finally{if(credential)rmSync(credential,{force:true})}
}
try{
 if(!temp||process.env.GITHUB_EVENT_NAME!=='workflow_dispatch'||process.env.GITHUB_REF!=='refs/heads/main'||process.env.GITHUB_REPOSITORY!=='luxhypnomaster/sulfi-hypnotherapy'||process.env.GITHUB_WORKFLOW_REF!=='luxhypnomaster/sulfi-hypnotherapy/.github/workflows/alchemist-server-deploy.yml@refs/heads/main')throw Error('UNTRUSTED');
 const read=createReadTransport({fetcher:fetch,credentials:{reader:env.GAS7_ONREZA_READER_TOKEN,config:env.P22_ONREZA_CONFIG_TOKEN},wait,timeoutSignal:n=>AbortSignal.timeout(n)});
 const report=await diagnose({env,read,googleRead:inspectGoogle,hash});
 const dir=resolve(temp,'alchemist-preflight');mkdirSync(dir,{recursive:true,mode:0o700});
 writeFileSync(join(dir,'P22_PREFLIGHT.json'),JSON.stringify(report,null,2),{mode:0o600});
 console.log('P22_PREFLIGHT_REPORT_WRITTEN');
 // A successful diagnostic run does not mean release readiness.
}catch{console.error('P22_PREFLIGHT_EXECUTION_FAILED');process.exitCode=78}
finally{if(credential)rmSync(credential,{force:true});for(const k of Object.keys(env))delete env[k]}
