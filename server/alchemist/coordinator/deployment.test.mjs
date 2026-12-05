import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {buildDormant} from './build-dormant.mjs';
import {deployDormant,sourceFingerprint} from './deploy-dormant.mjs';
const sha='a'.repeat(40);
const candidate=buildDormant(sha);
test('dormant bundle is deterministic, V8 script syntax, no activation or queue access',()=>{
  assert.deepEqual(buildDormant(sha),candidate);
  const c=vm.createContext({ContentService:{MimeType:{JSON:'json'},createTextOutput(text){return {setMimeType(){return text;}};}}});
  for(const f of candidate.files.filter(f=>f.type==='SERVER_JS'))vm.runInContext(f.source,c);
  assert.equal(typeof c.Gas7Core.createCoordinatorCore,'function');
  assert.equal(typeof c.Gas7Storage.createSnapshotStore,'function');
  assert.equal(typeof c.Gas7Orchestration.createOrchestrator,'function');
  assert.equal(typeof c.Gas7Cf1Coordinator.createCf1Coordinator,'function');
  assert.equal(typeof c.Gas7Cf1Store.createCf1SnapshotStore,'function');
  assert.equal(typeof c.Gas7Cf1Checkpoint.createCf1Checkpoint,'function');
  assert.equal(typeof c.Gas7Cf1Receiver.createCf1ReceiverGate,'function');
  assert.equal(typeof c.Gas7S2AdmissionStore.createS2AdmissionStore,'function');
  assert.equal(typeof c.Gas7S2GithubAdapter.createS2GithubAdapter,'function');
  assert.equal(typeof c.Gas7S2SyntheticExchange.createS2SyntheticExchange,'function');
  assert.equal(typeof c.Gas7S2WireReceiver.createS2WireReceiver,'function');
  assert.equal(typeof c.Gas7S2ProviderBinding.createS2ProviderBinding,'function');
  assert.equal(typeof c.Gas7S2JointReceiver.createS2JointReceiver,'function');
  assert.equal(typeof c.Gas7Cf1Executor.createCf1ExecutorDescriptors,'function');
  assert.equal(c.Gas7Core.createCoordinatorCore().emptyState().revision,0);
  assert.deepEqual(JSON.parse(c.doGet({parameter:{op:'health'}})),{ok:true,service:'GAS7',mode:'DORMANT',sourceSha:sha,operational:false});
  assert.equal(JSON.parse(c.doGet({parameter:{op:'queue'}})).code,'DORMANT_DENIED');
  assert.equal(JSON.parse(c.doPost({postData:{contents:'{"operation":"backup.tick"}'}})).ok,false);
  assert.equal(c.gas7ScheduledTick().ok,false);
  assert.throws(()=>buildDormant('wrong'),/SOURCE_SHA_REQUIRED/);
});
function fixture(){
  const old=[{name:'OldRuntime',type:'SERVER_JS',source:'function old(){}'},candidate.files.find(f=>f.name==='appsscript')];
  let head=old,dep=6,versions=[{versionNumber:6,description:'old'}],vs=new Map([[6,old]]);
  let evidence={scriptId:'script1',deploymentId:'deployment1',ownerVerified:true,privateVerified:true,triggerInventoryVerified:true,triggersSafe:true,exclusiveWriterVerified:true,rollbackVerified:true,rollbackRef:'rollback1'};
  const calls=[],fault={};
  const api={
    inspect:async()=>evidence,
    readHeadFiles:async()=>head,
    readVersionFiles:async(id,n)=>vs.get(n),
    versions:async()=>versions,
    readDeployment:async()=>({id:'deployment1',versionNumber:dep,executeAs:'USER_DEPLOYING',access:'ANYONE_ANONYMOUS'}),
    checkpoint:async x=>calls.push(x.stage),
    pushExistingSource:async(id,files)=>{assert.equal(id,'script1');calls.push('push');head=files;if(fault.push)throw Error('timeout');},
    createVersion:async(id,description)=>{calls.push('version');versions.push({versionNumber:7,description});vs.set(7,head);if(fault.version)throw Error('timeout');return 7;},
    updateExistingDeployment:async(id,d,n)=>{assert.equal(d,'deployment1');calls.push('update');dep=n;if(fault.update)throw Error('timeout');},
    health:async()=>({ok:true,service:'GAS7',mode:'DORMANT',sourceSha:sha,operational:false}),
    probeMutation:async()=>({ok:false,code:'DORMANT_DENIED'})
  };
  const args={candidate,pinnedTarget:{scriptId:'script1'},approval:{approved:true,scriptId:'script1',deploymentId:'deployment1',sourceSha:sha,previousVersion:6,previousVersionHash:sourceFingerprint(old),previousHeadHash:sourceFingerprint(old),candidateHash:sourceFingerprint(candidate.files),rollbackRef:'rollback1'}};
  const run=()=>deployDormant(api,args);
  const writes=()=>calls.filter(x=>['push','version','update'].includes(x));
  return {api,args,run,writes,fault,evidence,setHead:x=>{head=x;},setDep:x=>{dep=x;},setVersions:x=>{versions=x;}};
}
test('exact-target dormant deployment and replay do not create duplicate versions or deployments',async()=>{
  const f=fixture();assert.equal((await f.run()).stage,'DORMANT_VERIFIED');assert.deepEqual(f.writes(),['push','version','update']);assert.equal((await f.run()).version,7);assert.deepEqual(f.writes(),['push','version','update']);
});
for(const k of ['push','version','update'])test('interruption after '+k+' reconciles from remote readback without duplicate mutation',async()=>{
  const f=fixture();f.fault[k]=true;await assert.rejects(f.run(),/timeout/);f.fault[k]=false;assert.equal((await f.run()).stage,'DORMANT_VERIFIED');assert.deepEqual(f.writes(),['push','version','update']);
});
test('wrong approval or pinned target fails before any write',async()=>{
  const f=fixture();f.args.approval.scriptId='wrong';await assert.rejects(f.run(),/EXACT_APPROVAL_REQUIRED/);assert.deepEqual(f.writes(),[]);
});
for(const k of ['ownerVerified','privateVerified','triggerInventoryVerified','triggersSafe','exclusiveWriterVerified','rollbackVerified'])test('preflight gate '+k+' fails closed',async()=>{
  const f=fixture();f.evidence[k]=false;await assert.rejects(f.run(),/PREFLIGHT_BLOCKED/);assert.deepEqual(f.writes(),[]);
});
test('unexpected source or deployment fails closed',async()=>{
  const f=fixture();f.setHead([{name:'Other',type:'SERVER_JS',source:'x'}]);await assert.rejects(f.run(),/HEAD_CHANGED/);assert.deepEqual(f.writes(),[]);
  const g=fixture();g.setDep(99);await assert.rejects(g.run(),/DEPLOYMENT_CHANGED/);assert.deepEqual(g.writes(),[]);
});
test('new scope is refused even when the candidate digest is supplied',async()=>{
  const f=fixture();const c=structuredClone(candidate);const m=c.files.find(x=>x.type==='JSON');const j=JSON.parse(m.source);j.oauthScopes.push('new-scope');m.source=JSON.stringify(j);f.args.candidate=c;f.args.approval.candidateHash=sourceFingerprint(c.files);await assert.rejects(f.run(),/PREVIOUS_VERSION_OR_SCOPE_MISMATCH/);assert.deepEqual(f.writes(),[]);
});
test('no health acceptance if dormant probe authorizes a mutation',async()=>{
  const f=fixture();f.api.probeMutation=async()=>({ok:true});await assert.rejects(f.run(),/DORMANT_DENIAL_FAILED/);
});
