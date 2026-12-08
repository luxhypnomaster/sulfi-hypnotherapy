import {test} from 'node:test';import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';
test('missing OAuth and untrusted branch never create cloud project or write credentials',()=>{
 const script=new URL('../../../scripts/alchemist/deploy.mjs',import.meta.url);
 const env={...process.env};delete env.CLASPRC_JSON;
 const absent=spawnSync(process.execPath,[script.pathname],{env,encoding:'utf8'});assert.equal(absent.status,78);assert.match(absent.stderr,/GITHUB_SECRET_MISSING/);
 const present=spawnSync(process.execPath,[script.pathname],{env:{...env,CLASPRC_JSON:'SYNTHETIC_NOT_A_CREDENTIAL',GITHUB_EVENT_NAME:'pull_request',GITHUB_REF:'refs/pull/999/merge'},encoding:'utf8'});assert.equal(present.status,78);assert.match(present.stderr,/TRUSTED_MAIN_REQUIRED/);assert.doesNotMatch(present.stderr,/SYNTHETIC_NOT_A_CREDENTIAL/);
});

 
import {deployMvp,sourceFingerprint} from '../coordinator/deploy-dormant.mjs';
function cleanFixture({configure=false,privateVerified=true}={}){
 const sourceSha='a'.repeat(40),sid='script-fixture',did='deployment-fixture';
 const config={fullSourceVerified:true,ownerSubject:'owner',ownerEmail:'owner@example.test',
  ciAudience:'ci.apps.googleusercontent.com',androidWebAudience:'android.apps.googleusercontent.com',projectFolderId:'fixture'};
 const file=(name,source,type='SERVER_JS')=>({name,type,source});
 const initial=c=>file('InitialConfig','var AlchemistInitialConfig='+JSON.stringify(c)+';');
 const stable=file('appsscript',JSON.stringify({oauthScopes:['scope'],webapp:{executeAs:'USER_DEPLOYING',access:'ANYONE_ANONYMOUS'}}),'JSON');
 const old=[stable,initial({...config,sourceSha:'b'.repeat(40)}),file('Router','old'),file('Legacy','keep')];
 const files=[stable,initial({...config,sourceSha,gas7ProvisioningDigest:configure?'c'.repeat(64):null}),
  file('Router','new'),file('Legacy','keep'),...['CoordinatorMvpBundle','RsaVendor','GoogleJwt'].map(n=>file(n,n))];
 let head=old,dep=6,mutations=[],checkpoints=[],versions=[{versionNumber:6,description:'old'}],saved=new Map([[6,old]]);
 const api={inspect:async()=>({scriptId:sid,deploymentId:did,ownerVerified:true,privateVerified}),
  readHeadFiles:async()=>head,readVersionFiles:async(_,n)=>saved.get(n),
  readDeployment:async()=>({id:did,versionNumber:dep,executeAs:'USER_DEPLOYING',access:'ANYONE_ANONYMOUS',endpoint:'fixture'}),
  versions:async()=>versions,checkpoint:async v=>checkpoints.push(v),
  pushExistingSource:async(_,f)=>{mutations.push('push');head=f;},
  createVersion:async(_,description)=>{mutations.push('version');saved.set(7,head);versions.push({versionNumber:7,description});return 7;},
  updateExistingDeployment:async(_,__,n)=>{mutations.push('deploy');dep=n;},
  health:async()=>({ok:true,status:200,result:{gas7SourceSha:sourceSha,gas7Mode:'MVP_MANUAL_CANDIDATE'}}),
  ...(configure?{initialize:async()=>{mutations.push('initialize');return {state:'CONFIGURED',sourceSha,profilePresent:true,noncePresent:true,registryState:'UNINITIALIZED'};}}:{})};
 return {api,mutations,checkpoints,setHead:f=>{head=f;},setDep:n=>{dep=n;},args:{candidate:{profile:'gas7-mvp-v1',sourceSha,files},
  pinnedTarget:{scriptId:sid},approval:{sourceSha,scriptId:sid,deploymentId:did,previousVersion:6,
   previousHeadHash:sourceFingerprint(old),candidateHash:sourceFingerprint(files)}}};
}
test('GAS7 clean install without rollback, attestations or provisioning plan remains unconfigured; replay is read-only',async()=>{
 const x=cleanFixture();const r=await deployMvp(x.api,x.args);
 assert.equal(r.stage,'MVP_SOURCE_INSTALLED_UNCONFIGURED');assert.equal(r.operational,false);
 assert.deepEqual(x.mutations,['push','version','deploy']);
 assert.equal((await deployMvp(x.api,x.args)).stage,r.stage);
 assert.deepEqual(x.mutations,['push','version','deploy']);
});
test('GAS7 configured installation retains the existing initializer',async()=>{
 const x=cleanFixture({configure:true});const r=await deployMvp(x.api,x.args);
 assert.equal(r.stage,'MVP_CONFIGURED_UNVERIFIED_RUNTIME');
 assert.deepEqual(x.mutations,['push','version','deploy','initialize']);
});
test('GAS7 clean installation rejects unverified ACL and changed HEAD or deployment before mutation',async()=>{
 const x=cleanFixture({privateVerified:false});await assert.rejects(deployMvp(x.api,x.args),/MVP_EXISTING_TARGET_UNVERIFIED/);assert.deepEqual(x.mutations,[]);
 const y=cleanFixture();y.setHead([...y.args.candidate.files,{name:'Conflict',type:'SERVER_JS',source:'conflict'}]);await assert.rejects(deployMvp(y.api,y.args),/MVP_HEAD_CHANGED/);assert.deepEqual(y.mutations,[]);
 const z=cleanFixture();z.setDep(12);await assert.rejects(deployMvp(z.api,z.args),/MVP_DEPLOYMENT_CHANGED/);assert.deepEqual(z.mutations,[]);
});
test('GAS7 clean install cannot activate a plan-less initializer',async()=>{
 const x=cleanFixture();x.api.initialize=async()=>{throw Error('unexpected');};
 await assert.rejects(deployMvp(x.api,x.args),/MVP_PROVISION_CONFIG_REQUIRED/);assert.deepEqual(x.mutations,[]);
});
