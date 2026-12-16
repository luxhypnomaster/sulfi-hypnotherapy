import test from 'node:test';
import assert from 'node:assert/strict';
import {createDirectDelivery} from '../../../scripts/alchemist/direct-p22-delivery.mjs';
import {target} from '../../../scripts/alchemist/p22-preflight.mjs';
const old='a'.repeat(40),failedRef='b'.repeat(40),candidate='c'.repeat(40);
const dep='00000000-0000-4000-8000-000000000001',next='00000000-0000-4000-8000-000000000002',rel='00000000-0000-4000-8000-000000000003',nextRel='00000000-0000-4000-8000-000000000004',sourceId='00000000-0000-4000-8000-000000000005';
function fixture({busy=false,fail=false,sqlOk=true,identityDigest='a'.repeat(64),backendTls='FALSE',refConflict=false,competingLive=false,probeOnly=false,failedAudit=false,auditMissing=false,phase='LIVE',differentLive=false,servingUnavailable=false,inventoryUnavailable=false,autoDisabled=false,flagConflict=false,priorFailed=false,priorActive=false,priorChanges=false}={}){
 let head=refConflict?old:failedAudit?candidate:failedRef,promotions=0,live=false,inventoryReads=0;
 const row=(id,commitSha,status,isActive)=>({id,commitSha,status,isActive,isPreview:false,projectId:target.projectId,serviceId:target.serviceId,environmentId:target.environmentId});
 const prior=()=>row(dep,differentLive?'e'.repeat(40):old,'LIVE',true);
 const newRow=()=>row(next,candidate,fail||failedAudit?'FAILED':'LIVE',!fail&&!failedAudit);
 const failedDep='00000000-0000-4000-8000-000000000006';
 const failedPrior=()=>row(failedDep,failedRef,priorChanges&&inventoryReads>1?'BUILDING':'FAILED',priorActive);
 const vars={P22_ENVIRONMENT:'staging',P22_IAM_R1:flagConflict?'disabled':'enabled',P22_BACKUP:'disabled',P22_GOOGLE_WEB_AUDIENCE:'web',P22_DRIVE_CLIENT_ID:'media',P22_DRIVE_PROBE_FOLDER_ID:'folder',P22_GOOGLE_OWNER_SUBJECTS:'["owner"]',P22_MVP_PROFILE_JSON:JSON.stringify({version:1,database:'db',readerSubject:'reader',buildPolicy:{},ratePolicies:{}})};
 const effective=[...Object.entries(vars).map(([key,value])=>({key,value,isSecret:false,environmentId:target.environmentId,inherited:false})),
 ...['P22_GAS7_READER_CREDENTIAL_JSON','P22_IAM_R1_SESSION_KEY','P22_IAM_R1_RATE_KEY','P22_DRIVE_VAULT_KEY','P22_DRIVE_CLIENT_SECRET','P22_STAGE26_DATABASE_URL'].map(key=>({key,value:'fixture',isSecret:true,environmentId:target.environmentId,inherited:false}))];
 const read=async(_kind,p)=>{
  if(p.endsWith('/services'))return {services:[{serviceId:target.serviceId,sourceId,sourceType:'GIT',deletionRequestedAt:null,gitUrl:target.gitUrl,sourceRef:target.branch,rootDirectory:'.'}]};
  if(p.includes('/config?'))return {context:{productId:target.projectId,serviceId:target.serviceId,sourceId,environment:{productId:target.projectId,productEnvironmentId:target.environmentId}},effective};
  if(p.includes('?serviceId='))return {id:target.projectId,autoDeployEnabled:!autoDisabled};
  if(p.endsWith('/serving')&&servingUnavailable)throw Error('HTTP_503');
  if(p.endsWith('/serving'))return {environmentId:target.environmentId,desired:{generation:live?'103':'102',releaseId:live?nextRel:rel,phase:live?'LIVE':phase,activeEverywhere:live||phase==='LIVE'},observed:{known:true,deploymentId:live?next:dep,releaseId:live?nextRel:rel}};
  if(p.includes('/deployments/project/')&&inventoryUnavailable)throw Error('HTTP_503');
  if(p.includes('/deployments/project/')){inventoryReads++;const a=busy&&!promotions?[prior(),row(next,'d'.repeat(40),'BUILDING',false)]:promotions?[...(live&&!competingLive?[]:[prior()]),newRow()]:failedAudit?[prior(),newRow()]:[prior(),...(priorFailed?[failedPrior()]:[])];return {deployments:a,total:a.length};}
  if(p.endsWith(failedDep))return failedPrior();
  if(p.endsWith(dep))return prior();
  if(p.endsWith(next))return busy&&!promotions?row(next,'d'.repeat(40),'BUILDING',false):newRow();
  throw Error('UNEXPECTED_READ');
 };
 const git=async(method,p,body)=>{if(method==='PATCH'){assert.deepEqual(body,{sha:candidate,force:false});promotions++;head=candidate;}return {ref:'refs/heads/'+target.branch,object:{sha:head}};};
 const run=createDirectDelivery({candidate,previousRef:failedAudit?candidate:failedRef,previousLive:old,read,git,sqlCheck:async()=>sqlOk?{readOnly:true,databaseIdentity:'MATCH',transport:'TLS_VERIFIED',backendTls,exclusiveAttachment:true,namespace:'EMPTY',otherClientSessions:0,databaseIdentityDigest:identityDigest,...(failedAudit&&!auditMissing?{admission:{state:'COMPLETE',iam:{missing:['iam_test']}}}:{})}:null,ready:async()=>({status:200,body:{status:'ready',profile:'iam-r1-direct',backup:'DEFERRED'}}),wait:async()=>{if(!fail)live=true;},attempts:2,probeOnly}).run;
 return {run,promotions:()=>promotions};
}
test('DIRECT promotes exactly once from failed ref, not previous LIVE, and observes real READY',async()=>{const f=fixture();const r=await f.run();assert.equal(r.state,'READY');assert.equal(r.backendTls,'FALSE');assert.equal(f.promotions(),1);});
test('DIRECT denies competing executor, SQL uncertainty and ref mismatch before promotion',async()=>{for(const opts of [{busy:true},{sqlOk:false},{identityDigest:null},{backendTls:null},{refConflict:true}]){const f=fixture(opts);await assert.rejects(f.run());assert.equal(f.promotions(),0);}});
test('DIRECT failed native deployment is not replayed',async()=>{const f=fixture({fail:true});await assert.rejects(f.run(),/DIRECT_NATIVE_DEPLOY_FAILED/);assert.equal(f.promotions(),1);});

test('DIRECT refuses READY when previous writer remains active',async()=>{const f=fixture({competingLive:true});await assert.rejects(f.run(),/DIRECT_COMPETING_EXECUTOR/);assert.equal(f.promotions(),1);});

test('DB proof only does not promote or report READY',async()=>{const f=fixture({probeOnly:true});assert.deepEqual(await f.run(),{state:'DB_PROVIDER_PROOF_PASS',sqlNamespace:'EMPTY',databaseIdentityDigest:'a'.repeat(64),backendTls:'FALSE'});assert.equal(f.promotions(),0);});

test('failed-ref audit returns facts only and never promotes',async()=>{const f=fixture({probeOnly:true,failedAudit:true});const r=await f.run();assert.equal(r.state,'DB_SCHEMA_AUDIT_COMPLETE');assert.equal(r.provider.priorWriterFence,'NOT_ATTESTED');assert.deepEqual(r.admission.iam.missing,['iam_test']);assert.equal(f.promotions(),0);});
test('failed-ref audit cannot be used to retry a deployment or omit its snapshot',async()=>{assert.throws(()=>fixture({failedAudit:true}),/DIRECT_SOURCE_PIN/);const f=fixture({failedAudit:true,probeOnly:true,auditMissing:true});await assert.rejects(f.run(),/DIRECT_SCHEMA_AUDIT_REQUIRED/);assert.equal(f.promotions(),0);});

test('read-only audit survives prior LIVE conflict and nonconverged serving without pretending admission',async()=>{const f=fixture({probeOnly:true,failedAudit:true,phase:'DEGRADED',differentLive:true,refConflict:true,busy:true,flagConflict:true,autoDisabled:true});const r=await f.run();assert.equal(r.state,'DB_SCHEMA_AUDIT_COMPLETE');assert.equal(r.provider.previousLiveVerified,false);assert.equal(r.provider.previousLiveConverged,false);assert.equal(r.provider.refMatches,false);assert.equal(r.provider.noCompetingTargetDeployment,false);assert.equal(r.provider.mutationAuthorizedByAudit,false);assert.equal(f.promotions(),0);});
test('read-only audit retains SQL results when provider status is unavailable',async()=>{const f=fixture({probeOnly:true,failedAudit:true,servingUnavailable:true,inventoryUnavailable:true});const r=await f.run();assert.equal(r.state,'DB_SCHEMA_AUDIT_COMPLETE');assert.equal(r.provider.after.state,'UNAVAILABLE');assert.equal(r.provider.inventory.state,'UNAVAILABLE');assert.equal(r.provider.noCompetingTargetDeployment,false);assert.equal(f.promotions(),0);});
test('normal deployment still denies prior LIVE conflict before promotion',async()=>{for(const opts of [{phase:'DEGRADED'},{differentLive:true},{flagConflict:true},{autoDisabled:true}]){const f=fixture(opts);await assert.rejects(f.run());assert.equal(f.promotions(),0);}});

test('FINISHED with exact inactive failed predecessor allows native successor, not arbitrary divergence',async()=>{
 const good=fixture({phase:'FINISHED',priorFailed:true});
 assert.equal((await good.run()).state,'READY');assert.equal(good.promotions(),1);
 for(const opts of [{phase:'FINISHED'},{phase:'FINISHED',priorFailed:true,priorActive:true},{phase:'FINISHED',priorFailed:true,priorChanges:true}]){
  const f=fixture(opts);await assert.rejects(f.run());assert.equal(f.promotions(),0);
 }
});
