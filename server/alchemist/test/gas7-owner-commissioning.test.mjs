import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {deriveGas7Provisioning,provisionGas7,createGas7PrivateBindings} from '../coordinator/mvp-private-bindings.mjs';
import {createMvpGasRuntime} from '../coordinator/mvp-gas-runtime.mjs';
import {createGas7AuthorityStore} from '../coordinator/drive-authority.mjs';
import {createR1AuthorityCodec} from '../coordinator/r1-authority-codec.mjs';

const hash=s=>createHash('sha256').update(s).digest('hex');
const sourceSha='a'.repeat(40),nextSha='b'.repeat(40),seed='A'.repeat(43);
const documentId='1CoUcj9w8ckWN7CvphAKUH0Zi-PTUhk7G7zoyQuH0jN4',parentId='0ABrLaZRM6rT6Uk9PVA';
const scriptId='1810esAOGDfsUf6EYdT9y7uY5_v0dzBmb5YSfwPZkxtZJsKw_ByEre0Vc';
const googleAudience='test-web.apps.googleusercontent.com',subject='test-owner-subject';
const authority={documentId,parentId,ownerPermissionId:'test-owner-acl',readerPermissionId:null,scope:'test-scope',epoch:'test-epoch',ownerSubject:subject};
const ownerPlan={ownerUid:'test-existing-uid',genesisOperationId:'test-genesis',verificationRef:'test-verification',
 profile:{mode:'MVP_OWNER_ONLY',authority,googleAudience,targetRef:'test-target'},providerRead:null,providerWrite:null};
const uuid=n=>'00000000-0000-4000-8000-00000000000'+n;
const fullPlan={...ownerPlan,profile:{...ownerPlan.profile,mode:'MVP_MANUAL',authority:{...authority,readerPermissionId:'test-reader-acl'},
 r1Environment:'test-r1',r1Audience:'test-audience',serverId:'test-server',environment:'test-env',environmentId:uuid(2),
 effectMachineSubject:'test-workload',effectMachineAudience:'test-workload-audience',
 provider:{projectId:uuid(1),environmentId:uuid(2),serviceId:uuid(3),sourceId:uuid(4),
 branch:'deploy/task26-hobby-context',sourceRef:'refs/heads/deploy/task26-hobby-context',gitUrl:'https://github.com/luxhypnomaster/sulfi-hypnotherapy',
 rootDirectory:'onreza26',approvedCommitSha:'c'.repeat(40),recoveryReleaseId:null,recoveryDeploymentId:null,recoveryCommitSha:null,recoveryDigestAlgorithm:null,recoveryDigest:null}}};
const config=(plan,sha=sourceSha)=>({fullSourceVerified:true,ownerSubject:subject,ownerEmail:'owner@example.test',
 ciAudience:'test-ci.apps.googleusercontent.com',androidWebAudience:googleAudience,projectFolderId:'test-folder',sourceSha:sha,
 gas7ProvisioningDigest:hash(JSON.stringify(plan))});
function fixture(){
 const map=new Map();let raw='{"version":1,"state":"UNINITIALIZED"}',rev=1,reader=false,failSeal=false;
 const storePort={get:k=>map.get(k)??null,set(k,v){if(failSeal&&k==='gas7.mvp.provisioned.'+nextSha)throw Error('test-write-failed');map.set(k,v);},sha256:hash,withLock:fn=>fn()};
 const Drive={Files:{get:()=>({id:documentId,mimeType:'application/vnd.google-apps.document',trashed:false,ownedByMe:true,capabilities:{canEdit:true},parents:[parentId],owners:[{permissionId:authority.ownerPermissionId}]})},
 Permissions:{list:()=>({permissions:[{id:authority.ownerPermissionId,type:'user',role:'owner'},...(reader?[{id:'test-reader-acl',type:'user',role:'reader'}]:[])]})}};
 const ScriptApp={getScriptId:()=>scriptId,getOAuthToken:()=>'test-doc-token'};
 const UrlFetchApp={fetch(url,opts){
  if(opts.method==='post'){const q=JSON.parse(opts.payload);assert.equal(q.writeControl.requiredRevisionId,String(rev));raw=q.requests[1].insertText.text;rev++;return response({documentId});}
  return response({documentId,revisionId:String(rev),body:{content:[{startIndex:1,endIndex:raw.length+2,paragraph:{elements:[{textRun:{content:raw+'\n'}}]}}]}});
 }};
 function response(x){return {getResponseCode:()=>200,getContentText:()=>JSON.stringify(x)};}
 const inspectRegistry=profile=>createGas7AuthorityStore({Drive,UrlFetchApp,ScriptApp,storePort,profile,
 normalizeAuthority:createR1AuthorityCodec({ownerSubject:subject}).normalizeAuthority,admitBootstrap:()=>false,admitMutation:()=>false}).inspectProvisioning();
 function provision(plan,phase='apply',sha=sourceSha){
  return provisionGas7({storePort,sourceSha:sha,initialConfig:config(plan,sha),inspectRegistry,
   parameters:phase==='inspect'?{phase,plan}:{phase,plan,nonceSeed:storePort.get('gas7.mvp.nonceSeed.v1')===null?seed:null,providerReadKey:null,providerWriteKey:null}});
 }
 const verifyMachineIdentity=(credential,s,a)=>credential==='test-owner-token'&&s===subject&&a==='test-ci.apps.googleusercontent.com'?subject:null;
 const bindings=(plan,sha=sourceSha)=>createGas7PrivateBindings({storePort,ScriptApp,Drive,sourceSha:sha,verifyMachineIdentity,
 initialConfig:config(plan,sha),primitives:{verifyKey:()=>false}});
 const runtime=()=>createMvpGasRuntime({...bindings(ownerPlan),Drive,UrlFetchApp,ScriptApp,storePort,verifyMachineIdentity});
 return {map,storePort,provision,bindings,runtime,readRaw:()=>raw,reader:()=>{reader=true;},failSeal:v=>{failSeal=v;}};
}
function request(record,credential='test-owner-token'){return {version:1,operation:'gas7.bootstrap',credential,parameters:{targetRef:'test-target',record}};}
const record=()=>deriveGas7Provisioning(ownerPlan,config(ownerPlan),sourceSha).record;
test('exact owner-only plan excludes fabricated P22 bindings',()=>{
 assert.equal(deriveGas7Provisioning(ownerPlan,config(ownerPlan),sourceSha).profile.profile.mode,'MVP_OWNER_ONLY');
 for(const plan of [{...ownerPlan,profile:{...ownerPlan.profile,r1Audience:'fake'}},
  {...ownerPlan,profile:{...ownerPlan.profile,authority:{...authority,readerPermissionId:'fake'}}},
  {...ownerPlan,providerRead:{fake:true}}]){
   assert.throws(()=>deriveGas7Provisioning(plan,config(plan),sourceSha),/GAS7_PROVISION_PROFILE_INVALID/);
 }
 assert.equal(deriveGas7Provisioning(fullPlan,config(fullPlan),sourceSha).profile.profile.mode,'MVP_MANUAL');
});
test('owner-only provisioning, actual authority CAS, and deny-by-default',()=>{
 const f=fixture();assert.equal(f.provision(ownerPlan,'inspect').nonceMissing,true);
 assert.equal(f.provision(ownerPlan).commissioningMode,'MVP_OWNER_ONLY');
 assert.equal(f.provision(ownerPlan,'inspect').complete,true);
 const runtime=f.runtime();
 for(const operation of ['gas7.status','gas7.masterChallenge','gas7.effectClaim','gas7.effectFinish','gas7.enrollmentOffer','gas7.authorityMutate','gas7.queueInitialize','gas7.startupBackup','gas7.recoveryConfirm','gas7.releasePreparationPublish'])
  assert.equal(runtime.dispatch({...request(record()),operation}).status,403);
 assert.equal(runtime.dispatch(request(record(),'wrong')).ok,false);
 assert.equal(f.readRaw(),'{"version":1,"state":"UNINITIALIZED"}');
 assert.equal(runtime.dispatch(request(record())).ok,true);
 assert.equal(runtime.dispatch(request(record())).status,409);
 assert.equal(f.provision(ownerPlan,'inspect').registryState,'ACTIVE');
 assert.equal(f.provision(ownerPlan).registryState,'ACTIVE');
 assert.equal(f.storePort.get('gas7.mvp.nonceSeed.v1'),seed);
});
test('full stage cannot precede genesis or alter canonical coordinates, and cannot downgrade',()=>{
 const f=fixture();f.provision(ownerPlan);
 assert.throws(()=>f.provision(fullPlan,'apply',nextSha),/GAS7_PROVISION_GENESIS_REQUIRED|AUTHORITY_ACL_INCOMPLETE/);
 assert.equal(f.runtime().dispatch(request(record())).ok,true);
 const retained=['gas7.iam.authority.floor.v1','gas7.iam.effect.v1','gas7.mvp.bootstrap.v1','gas7.mvp.nonceSeed.v1'].map(k=>[k,f.storePort.get(k)]);
 const raw=f.readRaw();f.reader();
 const altered={...fullPlan,profile:{...fullPlan.profile,targetRef:'other'}};
 assert.throws(()=>f.provision(altered,'apply',nextSha),/GAS7_PROVISION_EXISTING_CONFLICT/);
 assert.throws(()=>f.provision({...fullPlan,ownerUid:'other'},'apply',nextSha),/GAS7_PROVISION_EXISTING_CONFLICT/);
 assert.equal(f.provision(fullPlan,'apply',nextSha).commissioningMode,'MVP_MANUAL');
 assert.equal(f.provision(fullPlan,'inspect',nextSha).complete,true);
 assert.equal(f.bindings(fullPlan,nextSha).profile.mode,'MVP_MANUAL');
 assert.equal(f.bindings(fullPlan,nextSha).admitBootstrap(record(),{credential:'test-owner-token'}),false);
 assert.throws(()=>f.bindings(ownerPlan),/GAS7_BINDING_REQUIRED/);
 assert.throws(()=>f.provision(ownerPlan),/GAS7_PROVISION_EXISTING_CONFLICT/);
 assert.equal(f.readRaw(),raw);for(const [k,value] of retained)assert.equal(f.storePort.get(k),value);
});
test('partial completion cannot open full runtime; exact retry preserves genesis',()=>{
 const f=fixture();f.provision(ownerPlan);assert.equal(f.runtime().dispatch(request(record())).ok,true);f.reader();
 const raw=f.readRaw(),floor=f.storePort.get('gas7.iam.authority.floor.v1');f.failSeal(true);
 assert.throws(()=>f.provision(fullPlan,'apply',nextSha),/test-write-failed/);
 assert.throws(()=>f.bindings(fullPlan,nextSha),/GAS7_BINDING_REQUIRED/);
 assert.throws(()=>f.bindings(ownerPlan),/GAS7_BINDING_REQUIRED/);
 f.failSeal(false);assert.equal(f.provision(fullPlan,'apply',nextSha).registryState,'ACTIVE');
 assert.equal(f.provision(fullPlan,'inspect',nextSha).complete,true);
 assert.equal(f.readRaw(),raw);assert.equal(f.storePort.get('gas7.iam.authority.floor.v1'),floor);
});
test('one candidate SHA may seal both separately approved stages without opening old configuration',()=>{
 const f=fixture();f.provision(ownerPlan);assert.equal(f.runtime().dispatch(request(record())).ok,true);f.reader();
 assert.equal(f.provision(fullPlan,'apply',sourceSha).commissioningMode,'MVP_MANUAL');
 assert.equal(f.provision(fullPlan,'inspect',sourceSha).complete,true);
 assert.equal(f.bindings(fullPlan,sourceSha).admitBootstrap(record(),{credential:'test-owner-token'}),false);
 assert.throws(()=>f.bindings(ownerPlan,sourceSha),/GAS7_BINDING_REQUIRED/);
 assert.throws(()=>f.provision(ownerPlan),/GAS7_PROVISION_EXISTING_CONFLICT/);
});
