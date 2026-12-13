import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {deployMvp,sourceFingerprint,resolveMvpInstallerPin,awaitMvpRead} from '../coordinator/deploy-dormant.mjs';
import {commissionGas7} from '../../../scripts/alchemist/greenfield-genesis.mjs';

const hash=s=>createHash('sha256').update(s).digest('hex');
const runtimeSha='a'.repeat(40),installerSha='b'.repeat(40),priorSha='c'.repeat(40);
const sid='fixture-script',did='fixture-deployment',endpoint='https://script.google.com/macros/s/fixture/exec';
const plan={ownerUid:'existing-uid',genesisOperationId:'fixture-genesis',profile:{mode:'MVP_MANUAL',targetRef:'fixture-target'},providerRead:{evidenceRef:'fixture-read'},providerWrite:null};
const record={state:'ACTIVE',sequence:1,operationId:'fixture-genesis',authority:{accounts:[{uid:'existing-uid',role:'OWNER'}]}};
const key='nrz_'+'A'.repeat(32),nonce='A'.repeat(43),digest=hash(JSON.stringify(plan));
function fixture({mode='INSTALL',installed=false,active=false,registry='UNINITIALIZED',configured=false}={}){
 const file=(name,source,type='SERVER_JS')=>({name,source,type});
 const common={fullSourceVerified:true,ownerSubject:'fixture-owner',ownerEmail:'owner@example.test',
  ciAudience:'ci.apps.googleusercontent.com',androidWebAudience:'app.apps.googleusercontent.com',projectFolderId:'fixture-folder'};
 const init=(sourceSha,gas7ProvisioningDigest)=>file('InitialConfig','var AlchemistInitialConfig='+JSON.stringify({...common,sourceSha,gas7ProvisioningDigest})+';');
 const manifest=file('appsscript',JSON.stringify({oauthScopes:['scope'],webapp:{executeAs:'USER_DEPLOYING',access:'ANYONE_ANONYMOUS'}}),'JSON');
 const old=[manifest,init(priorSha,null),file('Router','old'),file('Legacy','keep')];
 const files=[manifest,init(runtimeSha,digest),file('Router','new'),file('Legacy','keep'),
  ...['CoordinatorMvpBundle','RsaVendor','GoogleJwt'].map(n=>file(n,n))];
 const candidateHash=sourceFingerprint(files),description='gas7-mvp:'+runtimeSha+':'+candidateHash;
 const approval={sourceSha:runtimeSha,scriptId:sid,deploymentId:did,previousVersion:8,
  previousHeadHash:sourceFingerprint(old),previousVersionHash:sourceFingerprint(old),candidateHash,initializeOwner:true,provisioningDigest:digest};
 if(mode!=='INSTALL')Object.assign(approval,{mode,installerSha,resumeVersion:9});
 const args={candidate:{profile:'gas7-mvp-v1',sourceSha:runtimeSha,files},pinnedTarget:{scriptId:sid},approval,installerSha:mode==='INSTALL'?runtimeSha:installerSha};
 let head=installed?files:old,dep=active?9:8,inventory=[{versionNumber:8,description:'old'}],saved=new Map([[8,old]]);
 if(installed){inventory.push({versionNumber:9,description});saved.set(9,files);}
 const mutations=[],reads=[],checkpoints=[],faults={},retained={uid:plan.ownerUid,floor:'old-floor',nonce:registry==='ACTIVE'?'retained-seed':null,key:registry==='ACTIVE'?key:null};
 let privateVerified=true,ownerVerified=true,complete=configured,nowRegistry=registry,staleHead=0,staleDep=0,staleList=0,staleHealth=0,nonceCalls=0,inspectFailure=null,endpointNow=endpoint;
 const state=()=>({state:'INSPECTED',sourceSha:runtimeSha,commissioningMode:'MVP_MANUAL',registryState:nowRegistry,
  complete,sourceConfigured:complete,nonceMissing:retained.nonce===null,profilePresent:complete||nowRegistry==='ACTIVE',
  bootstrapPresent:complete||nowRegistry==='ACTIVE',providerReadPresent:retained.key!==null,providerWritePresent:false});
 const readInspect=async()=>{reads.push('inspect');if(inspectFailure)throw Error(inspectFailure);return state();};
 const maybeFault=(name,point)=>{if(faults[name]===point)throw Error('GAS7_COMMISSION_TRANSPORT_UNKNOWN');};
 const api={
  inspect:async()=>({scriptId:sid,deploymentId:did,ownerVerified,privateVerified}),
  readHeadFiles:async()=>{reads.push('head');if(staleHead>0){staleHead--;return old;}return head;},
  readVersionFiles:async(_,n)=>{reads.push('version:'+n);return saved.get(n);},
  readDeployment:async()=>{reads.push('deployment');let v=dep;if(staleDep>0){staleDep--;v=8;}return {id:did,versionNumber:v,executeAs:'USER_DEPLOYING',access:'ANYONE_ANONYMOUS',endpoint:endpointNow};},
  versions:async()=>{reads.push('inventory');if(staleList>0){staleList--;return inventory.filter(x=>x.versionNumber===8);}return inventory;},
  readWait:async()=>{reads.push('wait');},
  checkpoint:async v=>{checkpoints.push(v);},
  pushExistingSource:async(_,f)=>{mutations.push('push');maybeFault('push','before');head=f;if(faults.staleHead)staleHead=faults.staleHead;maybeFault('push','after');},
  createVersion:async(_,d)=>{mutations.push('version');maybeFault('version','before');saved.set(9,head);inventory.push({versionNumber:9,description:d});if(faults.staleList)staleList=faults.staleList;maybeFault('version','after');return 9;},
  updateExistingDeployment:async(_,__,n)=>{mutations.push('deploy');maybeFault('deploy','before');dep=n;if(faults.staleDep)staleDep=faults.staleDep;if(faults.staleHealth)staleHealth=faults.staleHealth;maybeFault('deploy','after');},
  health:async()=>{reads.push('health');let sha=dep===9?runtimeSha:priorSha;if(staleHealth>0){staleHealth--;sha=priorSha;}return {ok:true,status:200,result:{gas7SourceSha:sha,gas7Mode:'MVP_MANUAL_CANDIDATE'}};},
  initialize:async(_,__,n,qualify)=>{
   assert.equal(n,9);
   return commissionGas7({sourceSha:runtimeSha,provisioning:{plan,record,providerReadKey:key,providerWriteKey:null},initializeOwner:true,qualify,
    inspect:readInspect,
    apply:async q=>{
     mutations.push('apply');maybeFault('apply','before');assert.deepEqual(q.plan,plan);assert.equal(q.providerReadKey,key);assert.equal(q.providerWriteKey,null);
     if(retained.nonce===null){assert.equal(q.nonceSeed,nonce);retained.nonce=q.nonceSeed;}else assert.equal(q.nonceSeed,null);
     retained.key=key;complete=true;maybeFault('apply','after');return {...state(),state:'CONFIGURED'};
    },
    bootstrap:async q=>{
     mutations.push('genesis');maybeFault('genesis','before');assert.equal(nowRegistry,'UNINITIALIZED');assert.deepEqual(q,{targetRef:plan.profile.targetRef,record});
     nowRegistry='ACTIVE';retained.floor='genesis-floor';if(faults.genesis==='floor-lost')inspectFailure='AUTHORITY_HEAD_MISMATCH';
     maybeFault('genesis','after');return {ok:true,status:200,result:{sequence:1,digest:hash(JSON.stringify(record)),operationId:record.operationId}};
    },
    newNonce:()=>{nonceCalls++;return nonce;}
   });
  }
 };
 return {api,args,mutations,reads,checkpoints,faults,retained,files,old,saved,inventory,setHead:v=>head=v,setDep:v=>dep=v,
  setOwner:v=>ownerVerified=v,setPrivate:v=>privateVerified=v,setInspectFailure:v=>inspectFailure=v,setEndpoint:v=>endpointNow=v,
  nonceCalls:()=>nonceCalls,state,run:()=>deployMvp(api,args)};
}
test('INSTALL-01/04 virgin installation configures and creates exactly one OWNER; replay uses real readback',async()=>{
 const f=fixture(),v=await f.run();
 assert.equal(v.stage,'MVP_CONFIGURED_UNVERIFIED_RUNTIME');assert.equal(v.configuration.registryState,'ACTIVE');assert.equal(v.configuration.genesis,'CREATED');
 assert.deepEqual(f.mutations,['push','version','deploy','apply','genesis']);assert.equal(f.nonceCalls(),1);
 assert.equal((await f.run()).configuration.genesis,'ALREADY_ACTIVE');
 assert.deepEqual(f.mutations,['push','version','deploy','apply','genesis']);assert.equal(f.nonceCalls(),1);
});
test('INSTALL-04 ACTIVE update preserves existing UID, nonce, provider key and floor; no genesis',async()=>{
 const f=fixture({registry:'ACTIVE'}),old={...f.retained},v=await f.run();
 assert.equal(v.configuration.genesis,'ALREADY_ACTIVE');assert.deepEqual(f.retained,old);assert.equal(f.nonceCalls(),0);
 assert.deepEqual(f.mutations,['push','version','deploy','apply']);
});
test('INSTALL-03 v9 active RESUME uses distinct installer pin and has zero deploy capabilities',async()=>{
 const f=fixture({mode:'RESUME',installed:true,active:true});
 delete f.api.pushExistingSource;delete f.api.createVersion;delete f.api.updateExistingDeployment;
 const v=await f.run();assert.equal(v.sourceSha,runtimeSha);assert.equal(v.installerSha,installerSha);assert.equal(v.version,9);
 assert.deepEqual(f.mutations,['apply','genesis']);assert.equal((await f.run()).configuration.genesis,'ALREADY_ACTIVE');
 assert.deepEqual(f.mutations,['apply','genesis']);
});
test('INSTALL-03 exact existing v9 not active: RESUME is read-only and explicit ACTIVATE_EXISTING only switches version',async()=>{
 const f=fixture({mode:'RESUME',installed:true});await assert.rejects(f.run(),/MVP_RESUME_ACTIVE_VERSION_TIMEOUT/);assert.deepEqual(f.mutations,[]);
 const g=fixture({mode:'ACTIVATE_EXISTING',installed:true});delete g.api.pushExistingSource;delete g.api.createVersion;
 assert.equal((await g.run()).version,9);assert.deepEqual(g.mutations,['deploy','apply','genesis']);
 const h=fixture({mode:'ACTIVATE_EXISTING',installed:true,active:true});await h.run();assert.deepEqual(h.mutations,['apply','genesis']);
});
test('INSTALL-02 stale expected HEAD, inventory, deployment and health settle by bounded reads without repeat',async()=>{
 const f=fixture();Object.assign(f.faults,{staleHead:2,staleList:2,staleDep:2,staleHealth:2});
 assert.equal((await f.run()).configuration.registryState,'ACTIVE');
 assert.deepEqual(f.mutations,['push','version','deploy','apply','genesis']);
 assert.equal(f.reads.filter(x=>x==='wait').length,8);
});
test('INSTALL-02 bounded timeout and distinct immutable, HEAD, active-version, health mismatches',async()=>{
 const f=fixture();f.faults.staleDep=99;await assert.rejects(f.run(),/MVP_ACTIVE_VERSION_READBACK_TIMEOUT/);assert.deepEqual(f.mutations,['push','version','deploy']);assert.equal(f.reads.filter(x=>x==='wait').length,4);
 for(const [mutate,re] of [
  [f=>f.saved.set(9,f.old),/MVP_VERSION_READBACK_MISMATCH/],
  [f=>f.setHead([...f.files,{name:'Conflict',type:'SERVER_JS',source:'unknown'}]),/MVP_HEAD_CHANGED/],
  [f=>f.setDep(12),/MVP_DEPLOYMENT_CHANGED/],
  [f=>f.api.health=async()=>({ok:true,status:200,result:{gas7SourceSha:'d'.repeat(40),gas7Mode:'MVP_MANUAL_CANDIDATE'}}),/MVP_RUNTIME_SHA_MISMATCH/]
 ]){const x=fixture({mode:'RESUME',installed:true,active:true});mutate(x);await assert.rejects(x.run(),re);assert.deepEqual(x.mutations,[]);}
 const g=fixture();g.faults.staleHealth=99;await assert.rejects(g.run(),/MVP_RUNTIME_HEALTH_TIMEOUT/);assert.deepEqual(g.mutations,['push','version','deploy']);
});
test('INSTALL-02 lost mutation acknowledgement after push/create/deploy uses only positive observed settlement',async()=>{
 for(const phase of ['push','version','deploy']){
  const f=fixture();f.faults[phase]='after';assert.equal((await f.run()).configuration.registryState,'ACTIVE');
  assert.deepEqual(f.mutations,['push','version','deploy','apply','genesis']);
 }
});
test('INSTALL-02 unknown create without effect holds; fresh run requires exact absence evidence before creating',async()=>{
 const f=fixture();f.faults.version='before';await assert.rejects(f.run(),/MVP_VERSION_WRITE_UNKNOWN/);
 assert.deepEqual(f.mutations,['push','version']);delete f.faults.version;
 await assert.rejects(f.run(),/MVP_VERSION_ABSENCE_UNCERTAIN/);assert.deepEqual(f.mutations,['push','version']);
 f.args.approval.versionAbsence={latestVersion:7,evidenceRef:'verified-no-effect'};
 await assert.rejects(f.run(),/MVP_VERSION_ABSENCE_CHANGED/);assert.deepEqual(f.mutations,['push','version']);
 f.args.approval.versionAbsence.latestVersion=8;
 assert.equal((await f.run()).configuration.registryState,'ACTIVE');
 assert.deepEqual(f.mutations,['push','version','version','deploy','apply','genesis']);
});
test('INSTALL-02 lost update without confirmed effect does not call initialization or retry update',async()=>{
 const f=fixture();f.faults.deploy='before';await assert.rejects(f.run(),/MVP_DEPLOYMENT_WRITE_UNKNOWN/);
 assert.deepEqual(f.mutations,['push','version','deploy']);
 const g=fixture();g.api.updateExistingDeployment=async()=>{throw Error('MVP_DEPLOYMENT_RECEIPT_CONFLICT');};
 await assert.rejects(g.run(),/MVP_DEPLOYMENT_RECEIPT_CONFLICT/);assert.deepEqual(g.mutations,['push','version']);
});
test('INSTALL-04 lost apply or genesis ACK reconciles complete protected state, never replays mutation',async()=>{
 for(const phase of ['apply','genesis']){
  const f=fixture({mode:'RESUME',installed:true,active:true});f.faults[phase]='after';
  assert.equal((await f.run()).configuration.registryState,'ACTIVE');assert.deepEqual(f.mutations,['apply','genesis']);
  await f.run();assert.deepEqual(f.mutations,['apply','genesis']);assert.equal(f.nonceCalls(),1);
 }
});
test('INSTALL-04 unknown apply/genesis without positive readback and committed document without floor fail closed',async()=>{
 const f=fixture({mode:'RESUME',installed:true,active:true});f.faults.apply='before';
 await assert.rejects(f.run(),/GAS7_PROVISION_APPLY_UNSETTLED/);assert.deepEqual(f.mutations,['apply']);
 const g=fixture({mode:'RESUME',installed:true,active:true});g.faults.genesis='before';
 await assert.rejects(g.run(),/GAS7_GENESIS_UNSETTLED/);assert.deepEqual(g.mutations,['apply','genesis']);
 const h=fixture({mode:'RESUME',installed:true,active:true});h.faults.genesis='floor-lost';
 await assert.rejects(h.run(),/AUTHORITY_HEAD_MISMATCH/);await assert.rejects(h.run(),/AUTHORITY_HEAD_MISMATCH/);
 assert.deepEqual(h.mutations,['apply','genesis']);
});
test('INSTALL-05 incorrect SHA/digest/hash/target/identity/ACL fails before effects',async()=>{
 for(const [mutate,re] of [
  [f=>f.args.installerSha='d'.repeat(40),/MVP_INSTALLER_PIN_MISMATCH/],
  [f=>f.args.approval.provisioningDigest='d'.repeat(64),/MVP_PROVISION_CONFIG_REQUIRED/],
  [f=>f.args.approval.candidateHash='d'.repeat(64),/MVP_CANDIDATE_MISMATCH/],
  [f=>f.args.approval.previousVersionHash='d'.repeat(64),/MVP_PREVIOUS_VERSION_OR_SCOPE_MISMATCH/],
  [f=>f.args.approval.scriptId='wrong',/MVP_EXACT_APPROVAL_REQUIRED/],
  [f=>f.setOwner(false),/MVP_EXISTING_TARGET_UNVERIFIED/],
  [f=>f.setPrivate(false),/MVP_EXISTING_TARGET_UNVERIFIED/]
 ]){const f=fixture();mutate(f);await assert.rejects(f.run(),re);assert.deepEqual(f.mutations,[]);}
 for(const key of ['installerSha','candidateHash','provisioningDigest','resumeVersion','previousVersionHash','initializeOwner']){
  const f=fixture({mode:'RESUME',installed:true,active:true});delete f.args.approval[key];
  await assert.rejects(f.run(),/MVP_RESUME_EXACT_APPROVAL_REQUIRED/);assert.deepEqual(f.mutations,[]);
 }
});
test('INSTALL-04 protected UID/floor/plan conflict stops before apply or genesis',async()=>{
 for(const code of ['GAS7_PROVISION_EXISTING_CONFLICT','AUTHORITY_HEAD_MISMATCH','GAS7_PROVISION_PLAN_DENIED']){
  const f=fixture({mode:'RESUME',installed:true,active:true});f.setInspectFailure(code);
  await assert.rejects(f.run(),new RegExp(code));assert.deepEqual(f.mutations,[]);
 }
});
test('INSTALL-02 only safe expected reads retry; unexpected conflict never retried',async()=>{
 let n=0,w=0;assert.equal(await awaitMvpRead(async()=>++n,v=>v===3,{wait:async()=>{w++;}}),3);assert.equal(w,2);
 n=0;w=0;await assert.rejects(awaitMvpRead(async()=>{n++;throw Error('MVP_HEAD_CHANGED');},()=>true,{wait:async()=>{w++;}}),/MVP_HEAD_CHANGED/);assert.equal(n,1);assert.equal(w,0);
 n=0;w=0;await assert.rejects(awaitMvpRead(async()=>{n++;throw Error('SCRIPT_CONTENT_GET_503_UNSPECIFIED');},()=>true,{wait:async()=>{w++;}}),/MVP_READBACK_TIMEOUT/);assert.equal(n,5);assert.equal(w,4);
});
test('INSTALL-05 exact pin does not accept arbitrary old runtime in normal install or unknown mode',()=>{
 assert.throws(()=>resolveMvpInstallerPin({sourceSha:runtimeSha,mode:'INSTALL'},installerSha),/MVP_INSTALLER_PIN_MISMATCH/);
 assert.throws(()=>resolveMvpInstallerPin({sourceSha:runtimeSha,mode:'UNKNOWN'},runtimeSha),/MVP_INSTALLER_PIN_REQUIRED/);
});
test('INSTALL-04 explicit OWNER initialization cannot use an unconfigured candidate',async()=>{
 const f=fixture(),cfg=f.files.find(x=>x.name==='InitialConfig');
 cfg.source=cfg.source.replace(digest,'null').replace('"gas7ProvisioningDigest":"null"','"gas7ProvisioningDigest":null');
 f.args.approval.candidateHash=sourceFingerprint(f.files);delete f.args.approval.provisioningDigest;delete f.api.initialize;
 await assert.rejects(f.run(),/MVP_PROVISION_CONFIG_REQUIRED/);assert.deepEqual(f.mutations,[]);
});
