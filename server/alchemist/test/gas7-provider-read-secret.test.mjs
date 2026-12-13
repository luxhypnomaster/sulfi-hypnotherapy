import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {takeProviderReadSecret,resolveProviderReadSecret} from '../../../scripts/alchemist/provider-read-secret.mjs';
import {deriveGas7Provisioning,provisionGas7,createGas7PrivateBindings} from '../coordinator/mvp-private-bindings.mjs';
import {createOnrezaServingReader,providerReadPermissions} from '../coordinator/passive-gas-runtime.mjs';
const key='nrz_'+'A'.repeat(32),hash=createHash('sha256').update(key).digest('hex');
const projectId='01a21334-6ca1-7504-b994-a3b2a35445d4',environmentId='01a21334-6ca0-760d-ad58-0ae8114257f7',serviceId='01a21334-6ca1-752c-ad19-2ace271bde70';
const uid=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const branch='deploy/task26-hobby-context';
function fixture(){
 const v={projectId,environmentId,serviceId,sourceId:null,sourceRef:null,gitUrl:null,rootDirectory:null,branch,approvedCommitSha:'a'.repeat(40),recoveryDeploymentId:uid(1),recoveryReleaseId:uid(2),recoveryCommitSha:'b'.repeat(40),recoveryDigestAlgorithm:'BLAKE3',recoveryDigest:'c'.repeat(64)};
 const q={providerReadKey:null,providerWriteKey:null,plan:{profile:{mode:'MVP_MANUAL',environmentId,provider:v},providerRead:{projectId,environmentId,permissions:['projects.read','deployments.read'],credentialSha256:null,evidenceRef:'owner-key-metadata',validUntil:10000},providerWrite:null}};
 const bodies=[{services:[{serviceId,sourceType:'GIT',sourceId:uid(3),sourceRef:branch,gitUrl:'https://github.com/luxhypnomaster/sulfi-hypnotherapy',rootDirectory:'onreza26',deletionRequestedAt:null}]},{id:uid(1),projectId,environmentId,serviceId,commitSha:v.recoveryCommitSha,isPreview:false,status:'LIVE'},{releases:[{releaseId:uid(2),deploymentId:uid(1),contentDigest:{algorithm:v.recoveryDigestAlgorithm,value:v.recoveryDigest}}]}];
 const calls=[];
 const opts={clock:()=>1000,request:async(url,o)=>{calls.push(url);assert.equal(o.method,'GET');assert.equal(o.redirect,'error');assert.equal(o.headers['X-API-Key'],key);assert.match(url,/^https:\/\/api\.onreza\.ru\/v1\//);return {status:200,text:async()=>JSON.stringify(bodies[calls.length-1])};}};
 return {q,v,bodies,calls,opts};
}
function approval(){return {providerReadFromSecret:true,initializeOwner:true,registryReadback:true,provisioning:fixture().q};}
test('no explicit opt-in: secret removed, legacy approval untouched',()=>{const a={},e={GAS7_ONREZA_READER_TOKEN:key};assert.equal(takeProviderReadSecret(a,e),null);assert.deepEqual(a,{});assert.deepEqual(e,{});});
test('explicit opt-in removes secret from environment and flag from deployment approval',()=>{const a=approval(),e={GAS7_ONREZA_READER_TOKEN:key};assert.equal(takeProviderReadSecret(a,e),key);assert.equal(Object.hasOwn(a,'providerReadFromSecret'),false);assert.deepEqual(e,{});});
test('wrong opt-in, mode, owner authorization or missing key denied',()=>{for(const modify of [a=>a.providerReadFromSecret=false,a=>a.initializeOwner=false,a=>a.registryReadback=false,a=>a.provisioning.plan.profile.mode='MVP_OWNER_ONLY']){const a=approval(),e={GAS7_ONREZA_READER_TOKEN:key};modify(a);assert.throws(()=>takeProviderReadSecret(a,e),/GAS7_PROVIDER_SECRET_APPROVAL_REQUIRED/);assert.deepEqual(e,{});}assert.throws(()=>takeProviderReadSecret(approval(),{}),/MISSING_OR_INVALID/);});
test('three pinned read-only checks resolve null source fields and actual hash',async()=>{const {q,v,calls,opts}=fixture();const r=await resolveProviderReadSecret(q,key,opts);assert.equal(r.providerReadKey,key);assert.equal(r.plan.providerRead.credentialSha256,hash);assert.equal(r.plan.profile.provider.sourceId,uid(3));assert.equal(r.plan.profile.provider.rootDirectory,'onreza26');assert.equal(r.plan.profile.provider.sourceRef,branch);assert.equal(v.sourceId,null);assert.equal(q.providerReadKey,null);assert.equal(calls.length,3);assert.ok(!JSON.stringify(r.plan).includes(key));});
test('pre-approved matching hash and tuple retained; conflicting values denied',async()=>{let f=fixture();f.q.plan.providerRead.credentialSha256=hash;f.v.sourceRef=branch;assert.equal((await resolveProviderReadSecret(f.q,key,f.opts)).plan.providerRead.credentialSha256,hash);f=fixture();f.v.sourceId=uid(4);await assert.rejects(resolveProviderReadSecret(f.q,key,f.opts),/SOURCE_CONFLICT/);});
test('wrong hash, unsupported or insufficient grants, expired metadata, mixed keys or target denied before network',async()=>{for(const change of [f=>f.q.plan.providerRead.credentialSha256='d'.repeat(64),f=>f.q.plan.providerRead.permissions.push('projects.admin'),f=>f.q.plan.providerRead.permissions.push('workspace.admin'),f=>f.q.plan.providerRead.permissions=['deployments.read'],f=>f.q.plan.providerRead.permissions=['projects.read'],f=>f.q.plan.providerRead.permissions=['projects.read','projects.read'],f=>f.q.plan.providerRead.validUntil=999,f=>f.q.providerReadKey=key,f=>f.q.providerWriteKey=key,f=>f.q.plan.providerWrite={},f=>f.v.projectId=uid(5),f=>f.v.environmentId=uid(5),f=>f.v.serviceId=uid(5),f=>delete f.v.rootDirectory]){const f=fixture();change(f);await assert.rejects(resolveProviderReadSecret(f.q,key,f.opts),/GAS7_PROVIDER_SECRET_/);assert.equal(f.calls.length,0);}});
test('mismatched provider source and ambiguous service denied',async()=>{for(const change of [f=>f.bodies[0].services[0].sourceRef='main',f=>f.bodies[0].services[0].gitUrl='https://example.com',f=>f.bodies[0].services[0].deletionRequestedAt='now',f=>f.bodies[0].services.push(f.bodies[0].services[0])]){const f=fixture();change(f);await assert.rejects(resolveProviderReadSecret(f.q,key,f.opts),/SOURCE_MISMATCH/);}});
test('wrong recovery deployment and digest denied',async()=>{let f=fixture();f.bodies[1].environmentId=uid(6);await assert.rejects(resolveProviderReadSecret(f.q,key,f.opts),/DEPLOYMENT_MISMATCH/);f=fixture();f.bodies[2].releases[0].contentDigest.value='f'.repeat(64);await assert.rejects(resolveProviderReadSecret(f.q,key,f.opts),/RECOVERY_MISMATCH/);});
test('provider errors are sanitized, not retried, no body leakage',async()=>{for(const status of [401,403,429,500,302]){const f=fixture();let calls=0;f.opts.request=async()=>{calls++;return {status,text:async()=>{throw Error('must not read error body');}};};await assert.rejects(resolveProviderReadSecret(f.q,key,f.opts),e=>!e.message.includes(key)&&/^GAS7_PROVIDER_READ_(HTTP_[45]\d\d|RESPONSE)$/.test(e.message));assert.equal(calls,1);}const f=fixture();f.opts.request=async()=>{throw Error(key);};await assert.rejects(resolveProviderReadSecret(f.q,key,f.opts),{message:'GAS7_PROVIDER_READ_TRANSPORT'});});
test('expiry rechecked after provider reads',async()=>{const f=fixture();let t=0;f.opts.clock=()=>t++?10000:1000;await assert.rejects(resolveProviderReadSecret(f.q,key,f.opts),/SECRET_EXPIRED/);});

const deployGrants=['projects.read','deployments.read','env.read','domains.read','team.read','billing.read','deployments.write','env.write'];
test('Deploy preset and sufficient documented subset retained without permission rewriting',async()=>{
 for(const permissions of [deployGrants,['projects.read','deployments.read','env.read']]){
  const f=fixture();f.q.plan.providerRead.permissions=[...permissions];
  const r=await resolveProviderReadSecret(f.q,key,f.opts);
  assert.deepEqual(r.plan.providerRead.permissions,permissions);assert.equal(r.plan.providerWrite,null);
  assert.equal(r.providerWriteKey,null);assert.equal(f.calls.length,3);
 }
});
test('read policy retains legacy runtime-only read grant but requires both for commissioning or expanded grants',()=>{
 assert.equal(providerReadPermissions(['deployments.read']),true);
 assert.equal(providerReadPermissions(['deployments.read'],true),false);
 assert.equal(providerReadPermissions(['deployments.read','env.read']),false);
 for(const permissions of [null,[],['projects.read'],['deployments.read','projects.read','env.read','env.read'],
  [...deployGrants,'projects.write'],[...deployGrants,'domains.write'],[...deployGrants,'billing.write'],[...deployGrants,'unknown']])
  assert.equal(providerReadPermissions(permissions,true),false);
});
async function fullFixture(){
 const f=fixture();f.q.plan.providerRead.permissions=[...deployGrants];
 const q=await resolveProviderReadSecret(f.q,key,f.opts);
 const sourceSha='a'.repeat(40),owner='fixture-owner',aud='fixture-web.apps.googleusercontent.com';
 const plan={...q.plan,ownerUid:'fixture-uid',genesisOperationId:'fixture-genesis',verificationRef:'fixture-verified',
  profile:{...q.plan.profile,authority:{documentId:'1CoUcj9w8ckWN7CvphAKUH0Zi-PTUhk7G7zoyQuH0jN4',parentId:'0ABrLaZRM6rT6Uk9PVA',
   ownerPermissionId:'owner-acl',readerPermissionId:'reader-acl',scope:'fixture-scope',epoch:'fixture-epoch',ownerSubject:owner},
   r1Environment:'fixture-r1',r1Audience:'fixture-audience',googleAudience:aud,serverId:'fixture-server',environment:'fixture-env',
   targetRef:'fixture-target',effectMachineSubject:'fixture-workload',effectMachineAudience:'fixture-machine-audience'}};
 const sha=s=>createHash('sha256').update(s).digest('hex');
 const configFor=p=>({fullSourceVerified:true,ownerSubject:owner,ownerEmail:'fixture@example.test',ciAudience:'fixture-ci.apps.googleusercontent.com',
  androidWebAudience:aud,projectFolderId:'fixture-folder',sourceSha,gas7ProvisioningDigest:sha(JSON.stringify(p))});
 const config=configFor(plan),map=new Map(),storePort={get:k=>map.get(k)??null,set:(k,v)=>map.set(k,v),sha256:sha,withLock:fn=>fn()};
 let now=1000;
 const apply=(p=plan,readKey=key,writeKey=null)=>provisionGas7({storePort,sourceSha,initialConfig:configFor(p),
  parameters:{phase:'apply',plan:p,nonceSeed:'A'.repeat(43),providerReadKey:readKey,providerWriteKey:writeKey},
  inspectRegistry:()=>({state:'UNINITIALIZED'}),clock:()=>now});
 const bindings=()=>createGas7PrivateBindings({storePort,ScriptApp:{getScriptId:()=> '1810esAOGDfsUf6EYdT9y7uY5_v0dzBmb5YSfwPZkxtZJsKw_ByEre0Vc'},
  Drive:{},sourceSha,verifyMachineIdentity:()=>null,initialConfig:config,primitives:{verifyKey:()=>false},clock:()=>now});
 return {plan,sourceSha,config,configFor,apply,bindings,map,setNow:v=>now=v};
}
test('real provision and private runtime retain complete Deploy metadata, not a write binding',async()=>{
 const f=await fullFixture(),result=f.apply(),b=f.bindings(),c=b.readProviderCredential();
 assert.equal(result.state,'CONFIGURED');assert.equal(result.providerReadPresent,true);assert.equal(result.providerWritePresent,false);
 assert.deepEqual(JSON.parse(f.map.get('gas7.mvp.profile.v1')).providerRead.permissions,deployGrants);
 assert.equal(f.map.has('gas7.mvp.provider.write.v1'),false);assert.equal(b.manualBindings,null);
 assert.deepEqual(c.permissions,deployGrants);assert.equal(c.token,key);
 const req={environmentId,targetRef:'fixture-target',credential:c,noWake:true};
 assert.equal(b.admitProviderRead(req),true);
 for(const q of [{...req,environmentId:uid(7)},{...req,targetRef:'wrong'},{...req,noWake:false},
  {...req,credential:{...c,permissions:['projects.read','deployments.read']}},{...req,credential:{...c,token:'nrz_'+'B'.repeat(32)}}])
  assert.equal(b.admitProviderRead(q),false);
});
test('runtime read still rejects expired, mismatched key, target and metadata',async()=>{
 const f=await fullFixture();f.apply();const b=f.bindings();f.setNow(10000);assert.equal(b.readProviderCredential(),null);
 f.setNow(1000);f.map.set('gas7.mvp.provider.read.v1','nrz_'+'B'.repeat(32));assert.equal(b.readProviderCredential(),null);
 f.map.set('gas7.mvp.provider.read.v1',key);
 const original=JSON.parse(f.map.get('gas7.mvp.profile.v1'));
 for(const patch of [{environmentId:uid(8)},{projectId:uid(9)},{permissions:[...deployGrants,'projects.admin']},{permissions:['projects.read']}]){
  f.map.set('gas7.mvp.profile.v1',JSON.stringify({...original,providerRead:{...original.providerRead,...patch}}));
  assert.equal(f.bindings().readProviderCredential(),null);
 }
});
test('broader read key cannot fill a write slot or bypass exact provisioning seal',async()=>{
 const f=await fullFixture(),p=f.plan,m=p.providerRead;
 const write={...m,permissions:['deployments.write']};
 const sameKey={...p,providerWrite:write};
 assert.throws(()=>deriveGas7Provisioning(sameKey,f.configFor(sameKey),f.sourceSha),/GAS7_PROVISION_PROVIDER_METADATA/);
 const tooBroadWrite={...p,providerWrite:{...write,permissions:deployGrants,credentialSha256:'d'.repeat(64)}};
 assert.throws(()=>deriveGas7Provisioning(tooBroadWrite,f.configFor(tooBroadWrite),f.sourceSha),/GAS7_PROVISION_PROVIDER_METADATA/);
 assert.throws(()=>f.apply(p,key,key),/GAS7_PROVISION_EXISTING_CONFLICT/);
 assert.throws(()=>f.apply(p,'nrz_'+'B'.repeat(32)),/GAS7_PROVISION_PROVIDER_KEY_CONFLICT/);
 f.apply();assert.throws(()=>f.apply({...p,providerRead:{...m,evidenceRef:'different'}}),/GAS7_PROVISION_EXISTING_CONFLICT/);
});
test('MVP observer accepts admitted Deploy reader only for fixed GET; standalone observer remains narrow',async()=>{
 const f=await fullFixture();f.apply();const b=f.bindings(),calls=[];
 const response={environmentId,desired:{activeEverywhere:true,generation:'7',phase:'ACTIVE',releaseId:uid(2)},observed:{known:true,releaseId:uid(2)}};
 const opts={UrlFetchApp:{fetch(url,o){calls.push([url,o]);return {getResponseCode:()=>200,getContentText:()=>JSON.stringify(response)};}},
  clock:()=>1000,environmentId,targetRef:'fixture-target',readCredential:b.readProviderCredential,admit:b.admitProviderRead};
 const req={targetRef:'fixture-target',deadlineMs:2000,noWake:true};
 assert.equal(createOnrezaServingReader(opts)(req),null);assert.equal(calls.length,0);
 const reader=createOnrezaServingReader({...opts,allowDeployPermissions:true});
 assert.equal(reader(req).serving,'ACTIVE_REVISION_CONFIRMED');assert.equal(calls.length,1);
 assert.equal(calls[0][0],'https://api.onreza.ru/v1/environments/'+environmentId+'/serving');
 assert.equal(calls[0][1].method,'get');assert.equal(calls[0][1].followRedirects,false);
 for(const q of [{...req,targetRef:'wrong'},{...req,noWake:false},{...req,deadlineMs:999}])assert.equal(reader(q),null);
 assert.equal(createOnrezaServingReader({...opts,allowDeployPermissions:true,admit:()=>false})(req),null);assert.equal(calls.length,1);
});
