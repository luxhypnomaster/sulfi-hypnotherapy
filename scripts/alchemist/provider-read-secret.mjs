// CI only: resolve an explicitly approved repository secret and fixed ONREZA
// source tuple before the original provisioning validator and digest seal.
import {createHash} from 'node:crypto';
import {providerReadPermissions} from '../../server/alchemist/coordinator/passive-gas-runtime.mjs';
const fail=code=>{throw Error(code);};
const exact=(v,k)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.hasOwn(v,x));
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v);
const git=v=>typeof v==='string'&&/^[a-f0-9]{40}$/.test(v);
const hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const id=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v)&&!['constructor','prototype','__proto__'].includes(v);
const token=v=>typeof v==='string'&&/^nrz_[A-Za-z0-9]{32}$/.test(v);
const projectId='01a21334-6ca1-7504-b994-a3b2a35445d4';
const environmentId='01a21334-6ca0-760d-ad58-0ae8114257f7';
const serviceId='01a21334-6ca1-752c-ad19-2ace271bde70';
const repo='https://github.com/luxhypnomaster/sulfi-hypnotherapy';
export function takeProviderReadSecret(approval,env){
 // Never propagate the raw secret to build/clasp subprocess environments.
 const value=env.GAS7_ONREZA_READER_TOKEN;
 delete env.GAS7_ONREZA_READER_TOKEN;
 if(!approval||!Object.hasOwn(approval,'providerReadFromSecret'))return null;
 if(approval.providerReadFromSecret!==true||approval.initializeOwner!==true||approval.registryReadback!==true||
    approval.provisioning?.plan?.profile?.mode!=='MVP_MANUAL')fail('GAS7_PROVIDER_SECRET_APPROVAL_REQUIRED');
 if(!token(value))fail('GAS7_PROVIDER_READ_SECRET_MISSING_OR_INVALID');
 delete approval.providerReadFromSecret;
 return value;
}
export async function resolveProviderReadSecret(q,key,{request=fetch,clock=()=>Date.now()}={}){
 const plan=q?.plan,p=plan?.profile,v=p?.provider,m=plan?.providerRead;
 if(!token(key)||!exact(q,['plan','providerReadKey','providerWriteKey'])||q.providerReadKey!==null||
    q.providerWriteKey!==null||plan.providerWrite!==null||p?.mode!=='MVP_MANUAL'||
    p.environmentId!==environmentId||v?.projectId!==projectId||v?.environmentId!==environmentId||v?.serviceId!==serviceId||
    !['deploy/task26-hobby-context','release/protocol22'].includes(v.branch)||!git(v.approvedCommitSha)||
    !uuid(v.recoveryDeploymentId)||!uuid(v.recoveryReleaseId)||!git(v.recoveryCommitSha)||
    !['SHA256','BLAKE3'].includes(v.recoveryDigestAlgorithm)||!hex(v.recoveryDigest)||
    !exact(m,['projectId','environmentId','permissions','credentialSha256','evidenceRef','validUntil'])||
    m.projectId!==projectId||m.environmentId!==environmentId||
    !providerReadPermissions(m.permissions,true)||
    !id(m.evidenceRef)||!Number.isSafeInteger(m.validUntil)||m.validUntil<=clock())fail('GAS7_PROVIDER_SECRET_PLAN_INVALID');
 const digest=createHash('sha256').update(key).digest('hex');
 if(m.credentialSha256!==null&&m.credentialSha256!==digest)fail('GAS7_PROVIDER_SECRET_HASH_CONFLICT');
 for(const field of ['sourceId','sourceRef','gitUrl','rootDirectory'])if(!Object.hasOwn(v,field))fail('GAS7_PROVIDER_SECRET_PLAN_INVALID');
 async function get(path){
  let response;try{response=await request('https://api.onreza.ru'+path,{method:'GET',headers:{'X-API-Key':key,Accept:'application/json','Cache-Control':'no-cache'},redirect:'error',signal:AbortSignal.timeout(15000)});}catch{fail('GAS7_PROVIDER_READ_TRANSPORT');}
  if(response.status!==200){const s=response.status;fail(Number.isInteger(s)&&s>=400&&s<=599?'GAS7_PROVIDER_READ_HTTP_'+s:'GAS7_PROVIDER_READ_RESPONSE');}
  // Never emit provider bodies, headers, exceptions or raw credentials.
  try{const raw=await response.text();if(typeof raw!=='string'||raw.length>1048576)fail('GAS7_PROVIDER_READ_RESPONSE');return JSON.parse(raw);}catch{fail('GAS7_PROVIDER_READ_RESPONSE');}
 }
 const services=await get('/v1/projects/'+projectId+'/services');
 const rows=Array.isArray(services?.services)?services.services.filter(s=>s?.serviceId===serviceId):[];
 const s=rows[0];
 if(rows.length!==1||s.sourceType!=='GIT'||s.deletionRequestedAt!==null||!uuid(s.sourceId)||
    ![v.branch,'refs/heads/'+v.branch].includes(s.sourceRef)||![repo,repo+'.git'].includes(s.gitUrl)||
    typeof s.rootDirectory!=='string'||s.rootDirectory.length>256||!/^[A-Za-z0-9_./-]*$/.test(s.rootDirectory))fail('GAS7_PROVIDER_SOURCE_MISMATCH');
 const actual={sourceId:s.sourceId,sourceRef:s.sourceRef,gitUrl:s.gitUrl,rootDirectory:s.rootDirectory};
 for(const [k,value] of Object.entries(actual))if(v[k]!==null&&v[k]!==value)fail('GAS7_PROVIDER_SOURCE_CONFLICT');
 // Both read permissions must actually work on the pinned target. Verify the
 // retained recovery tuple independently; do not mutate or wake the service.
 const d=await get('/v1/deployments/'+v.recoveryDeploymentId);
 if(d?.id!==v.recoveryDeploymentId||d.projectId!==projectId||d.environmentId!==environmentId||d.serviceId!==serviceId||
    d.commitSha!==v.recoveryCommitSha||d.isPreview!==false||typeof d.status!=='string')fail('GAS7_PROVIDER_DEPLOYMENT_MISMATCH');
 const releases=await get('/v1/environments/'+environmentId+'/releases');
 const matches=Array.isArray(releases?.releases)?releases.releases.filter(r=>r?.releaseId===v.recoveryReleaseId):[];
 const r=matches[0];
 if(matches.length!==1||r.deploymentId!==v.recoveryDeploymentId||r.contentDigest?.algorithm!==v.recoveryDigestAlgorithm||r.contentDigest?.value!==v.recoveryDigest)fail('GAS7_PROVIDER_RECOVERY_MISMATCH');
 if(m.validUntil<=clock())fail('GAS7_PROVIDER_SECRET_EXPIRED');
 // The owner supplies actual permission/expiry metadata. Successful GETs prove
 // effective read access, not absence of additional permissions in the platform.
 // Hash the actual secret inside trusted CI, then retain the original validator.
 return {...q,providerReadKey:key,plan:{...plan,profile:{...p,provider:{...v,...actual}},providerRead:{...m,credentialSha256:digest}}};
}
