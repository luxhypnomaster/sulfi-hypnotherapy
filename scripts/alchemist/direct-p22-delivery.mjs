// DIRECT-P22 delivery: exact GitHub FF -> native ONREZA AUTO -> actual READY.
// No GAS7 admission, effect, approval, workload, receipt or deployment journal.
import {target} from './p22-preflight.mjs';
const sha=x=>typeof x==='string'&&/^[a-f0-9]{40}$/.test(x);
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(x);
const gen=x=>typeof x==='string'&&/^(0|[1-9][0-9]{0,19})$/.test(x);
const check=(v,c)=>{if(!v)throw Error(c);};
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const ref='refs/heads/'+target.branch;
const servicePath='/v1/projects/'+target.projectId+'/services';
const configPath=servicePath+'/'+target.serviceId+'/config?environmentId='+target.environmentId;
const projectPath='/v1/projects/'+target.projectId+'?serviceId='+target.serviceId;
const servingPath='/v1/environments/'+target.environmentId+'/serving';
const deploymentPath=id=>'/v1/deployments/'+id;
const terminal=new Set(['SKIPPED','LIVE','STOPPED','FAILED','CANCELLED']);
const busy=new Set(['PENDING','QUEUED','BUILDING','UPLOADING','INGESTING','SMOKE_TESTING']);
export function directConfig(v,sourceId,{auditOnly=false}={}){
 const c=v?.context,e=c?.environment;
 check(c?.productId===target.projectId&&c.serviceId===target.serviceId&&(auditOnly?uuid(c.sourceId):c.sourceId===sourceId)&&
  e?.productEnvironmentId===target.environmentId&&e.productId===target.projectId&&Array.isArray(v.effective),'DIRECT_CONFIG_SCOPE');
 const map=new Map();
 for(const x of v.effective){check(typeof x?.key==='string'&&typeof x.isSecret==='boolean'&&!map.has(x.key),'DIRECT_CONFIG_AMBIGUOUS');map.set(x.key,x);}
 const val=k=>{const x=map.get(k);check(x?.isSecret===false&&typeof x.value==='string'&&x.value.length>0,'DIRECT_CONFIG_REQUIRED');return x.value;};
 if(!auditOnly){
 for(const [k,want] of Object.entries({P22_ENVIRONMENT:'staging',P22_IAM_R1:'enabled',P22_BACKUP:'disabled'}))check(val(k)===want,'DIRECT_CONFIG_FLAGS');
 for(const [k,deny] of Object.entries({P22_STAGING_SYNTHETIC:'enabled',P22_STAGING_GOOGLE:'enabled',P22_DRIVE_BOOTSTRAP:'enabled',P22_ADMIN_IAM_WRITES:'enabled',P22_MIGRATION_MODE:'window'})){
  const x=map.get(k);check(!x||x.isSecret===false&&x.value!==deny,'DIRECT_CONFIG_FLAGS');
 }
 check(!map.has('P22_E0_PROFILE')||map.get('P22_E0_PROFILE').isSecret===false&&!map.get('P22_E0_PROFILE').value,'DIRECT_CONFIG_FLAGS');
 for(const k of ['P22_GAS7_READER_CREDENTIAL_JSON','P22_IAM_R1_SESSION_KEY','P22_IAM_R1_RATE_KEY','P22_DRIVE_VAULT_KEY','P22_DRIVE_CLIENT_SECRET'])
  check(map.get(k)?.isSecret===true,'DIRECT_CONFIG_CREDENTIAL_MISSING');
 }
 const db=map.get('P22_STAGE26_DATABASE_URL');
 check(db?.isSecret===true&&db.environmentId===target.environmentId&&db.inherited===false,'DIRECT_CONFIG_DB_SCOPE');
 const profile=map.get('P22_MVP_PROFILE_JSON');
 check(profile?.environmentId===target.environmentId&&profile.inherited===false,'DIRECT_CONFIG_SCOPE');
 let p;try{p=JSON.parse(val('P22_MVP_PROFILE_JSON'));}catch{throw Error('DIRECT_CONFIG_PROFILE');}
 check(p?.version===1&&typeof p.database==='string'&&p.database.length>0&&(auditOnly||typeof p.readerSubject==='string'&&p.readerSubject.length>0&&p.buildPolicy&&p.ratePolicies),'DIRECT_CONFIG_PROFILE');
 if(!auditOnly){val('P22_GOOGLE_WEB_AUDIENCE');val('P22_DRIVE_CLIENT_ID');val('P22_DRIVE_PROBE_FOLDER_ID');
 check(map.has('P22_GOOGLE_OWNER_SUBJECTS'),'DIRECT_CONFIG_OWNER');}
 return {database:p.database,databaseValue:db.value,profileBinding:{database:p.database,scope:p.scope,epoch:p.epoch,targetRef:p.targetRef}};
}
export function createDirectDelivery({candidate,previousRef,previousLive,read,git,sqlCheck,ready,wait,attempts=180,probeOnly=false,prepareClean=null,restoreVault=null,usePreparedSchema=false}){
 const failedAudit=probeOnly===true&&candidate===previousRef;
 check([candidate,previousRef,previousLive].every(sha)&&(candidate!==previousRef||failedAudit)&&candidate!==previousLive,'DIRECT_SOURCE_PIN');
 check([read,git,sqlCheck,ready,wait].every(f=>typeof f==='function'),'DIRECT_PORT_REQUIRED');
 async function source(){
  const v=await read('config',servicePath),a=v?.services?.filter(x=>x.serviceId===target.serviceId);
  check(a?.length===1,'DIRECT_SERVICE_SCOPE');const s=a[0];
  check(uuid(s.sourceId)&&s.sourceType==='GIT'&&s.deletionRequestedAt===null&&
   [target.gitUrl,target.gitUrl+'.git'].includes(s.gitUrl)&&[target.branch,ref].includes(s.sourceRef)&&['','.','./'].includes(s.rootDirectory),'DIRECT_SERVICE_SOURCE');
  const p=await read('config',projectPath);
  check((p?.id===target.projectId||p?.productId===target.projectId)&&p.autoDeployEnabled===true,'DIRECT_AUTO_REQUIRED');
  return s.sourceId;
 }
 async function serving(){
  const v=await read('reader',servingPath),d=v?.desired,o=v?.observed;
  check(v?.environmentId===target.environmentId&&d&&o&&gen(d.generation)&&uuid(o.deploymentId)&&uuid(o.releaseId)&&
   typeof d.activeEverywhere==='boolean'&&typeof o.known==='boolean'&&typeof d.phase==='string','DIRECT_SERVING_UNKNOWN');
  check(o.known===true,'DIRECT_SERVING_UNKNOWN');
  const row=await read('reader',deploymentPath(o.deploymentId));
  check(row?.id===o.deploymentId&&row.projectId===target.projectId&&row.environmentId===target.environmentId&&row.serviceId===target.serviceId&&
   row.isPreview===false&&sha(row.commitSha)&&row.status==='LIVE'&&row.isActive===true,'DIRECT_LIVE_UNKNOWN');
  return {generation:d.generation,phase:d.phase,converged:d.activeEverywhere===true&&d.releaseId===o.releaseId,
   deploymentId:o.deploymentId,releaseId:o.releaseId,commitSha:row.commitSha};
 }
 async function inventory(){
  let offset=0,total=null;const seen=new Set(),out=[];
  for(let page=0;page<10;page++){
   const v=await read('reader','/v1/deployments/project/'+target.projectId+'?limit=100&offset='+offset+'&isPreview=false');
   check(Array.isArray(v?.deployments)&&Number.isSafeInteger(v.total)&&v.total>=0&&v.total<=1000&&
    (total===null||total===v.total)&&v.deployments.length<=100&&offset+v.deployments.length<=v.total&&
    (offset===v.total||v.deployments.length>0),'DIRECT_INVENTORY_UNKNOWN');total=v.total;
   for(const r of v.deployments){
    check(uuid(r?.id)&&!seen.has(r.id)&&r.isPreview===false&&typeof r.isActive==='boolean'&&
     (terminal.has(r.status)||busy.has(r.status)),'DIRECT_INVENTORY_UNKNOWN');seen.add(r.id);
    // Inspect only current or candidate-related rows. Historical terminal
    // unreferenced rows cannot authorize a writer.
    if(!busy.has(r.status)&&!r.isActive&&r.commitSha!==candidate&&r.commitSha!==previousRef)continue;
    const d=await read('reader',deploymentPath(r.id));
    check(d?.id===r.id&&d.projectId===target.projectId&&uuid(d.environmentId)&&uuid(d.serviceId)&&d.isPreview===false&&
     d.status===r.status&&d.isActive===r.isActive&&d.commitSha===r.commitSha,'DIRECT_INVENTORY_CHANGED');
    if(d.environmentId===target.environmentId&&d.serviceId===target.serviceId)out.push(d);
   }
   offset+=v.deployments.length;if(offset===total)break;
  }
  check(offset===total,'DIRECT_INVENTORY_UNKNOWN');return out;
 }
 async function refRead(){
  const v=await git('GET','/git/ref/heads/'+target.branch);
  check(v?.ref===ref&&sha(v.object?.sha),'DIRECT_REF_UNKNOWN');return v.object.sha;
 }
 // An inventory is evidence, not an authorization. All delivery gates below
 // remain unchanged; provider status must never veto a read-only DB inventory.
 async function audit(){
  const capture=async fn=>{try{return {state:'READ',value:await fn()};}catch(e){return {state:'UNAVAILABLE',code:typeof e?.message==='string'&&/^[A-Z][A-Z0-9_]{1,100}$/.test(e.message)?e.message:'READ_UNKNOWN'};}};
  const before=await capture(serving);
  const refBefore=await capture(refRead);
  const cfg=directConfig(await read('config',configPath),null,{auditOnly:true});
  const sql=await sqlCheck(cfg);
  check(sql?.readOnly===true&&sql.databaseIdentity==='MATCH'&&sql.transport==='TLS_VERIFIED'&&['MATCH','FALSE','NULL','UNKNOWN'].includes(sql.backendTls)&&sql.exclusiveAttachment===true&&
   ['EMPTY','OCCUPIED'].includes(sql.namespace)&&/^[a-f0-9]{64}$/.test(sql.databaseIdentityDigest??''),'DIRECT_SQL_UNVERIFIED');
  check(sql.admission&&['COMPLETE','PARTIAL'].includes(sql.admission.state),'DIRECT_SCHEMA_AUDIT_REQUIRED');
  const after=await capture(serving),refAfter=await capture(refRead);
  const rows=await capture(async()=>(await inventory()).map(r=>({id:r.id,commitSha:sha(r.commitSha)?r.commitSha:null,status:r.status,isActive:r.isActive})));
  const current=after.state==='READ'?after.value:null,seen=rows.state==='READ'?rows.value:null;
  const attempted=seen?.filter(r=>r.commitSha===candidate)??[];
  return {state:'DB_SCHEMA_AUDIT_'+sql.admission.state,sqlNamespace:sql.namespace,databaseIdentityDigest:sql.databaseIdentityDigest,backendTls:sql.backendTls,otherClientSessions:sql.otherClientSessions,
   provider:{before,after,refBefore,refAfter,inventory:rows,previousLiveVerified:current?.commitSha===previousLive,
    previousLiveConverged:current?.converged===true,servingStable:before.state==='READ'&&after.state==='READ'&&same(before.value,after.value),
    refMatches:refBefore.value===previousRef&&refAfter.value===previousRef,
    failedCandidateVerified:attempted.length>0&&attempted.every(r=>!r.isActive&&['FAILED','CANCELLED'].includes(r.status)),
    noCompetingTargetDeployment:!!current&&!!seen&&seen.every(r=>!busy.has(r.status)&&(!r.isActive||r.id===current.deploymentId)),
    priorWriterFence:'NOT_ATTESTED',mutationAuthorizedByAudit:false},admission:sql.admission};
 }
 async function run(){
  if(failedAudit)return audit();
  const sourceId=await source(),before=await serving();
  check(before.commitSha===previousLive,'DIRECT_PREVIOUS_LIVE_CONFLICT');
  const rows=await inventory();
  // FINISHED alone is not proof of convergence or of the preceding failure.
  // Distinguish the exact failed branch predecessor from the actual LIVE.
  const failedPredecessor=(observed,inventoryRows)=>{
   const prior=inventoryRows.filter(r=>r.commitSha===previousRef);
   return observed.phase==='FINISHED'&&previousRef!==previousLive&&
    prior.length===1&&prior.every(r=>!r.isActive&&['FAILED','CANCELLED'].includes(r.status));
  };
  const settled=before.converged||['FAILED','CANCELLED'].includes(before.phase);
  check(settled||failedPredecessor(before,rows),'DIRECT_PREVIOUS_LIVE_CONFLICT');
  check(rows.every(r=>!busy.has(r.status)&&(!r.isActive||r.id===before.deploymentId)),'DIRECT_COMPETING_EXECUTOR');
  check(!rows.some(r=>r.commitSha===candidate),'DIRECT_CANDIDATE_ALREADY_ATTEMPTED');
  const config=directConfig(await read('config',configPath),sourceId);
  const sql=await sqlCheck(config);
  check(sql?.readOnly===true&&sql.databaseIdentity==='MATCH'&&sql.transport==='TLS_VERIFIED'&&['MATCH','FALSE','NULL','UNKNOWN'].includes(sql.backendTls)&&sql.exclusiveAttachment===true&&
   ['EMPTY','OCCUPIED'].includes(sql.namespace)&&/^[a-f0-9]{64}$/.test(sql.databaseIdentityDigest??''),'DIRECT_SQL_UNVERIFIED');
  // Empty database must have no other client sessions before first DDL.
  if(sql.namespace==='EMPTY')check(sql.otherClientSessions===0,'DIRECT_DB_WRITER_PRESENT');
  check(await refRead()===previousRef,'DIRECT_REF_CONFLICT');
  check(same(before,await serving()),'DIRECT_LIVE_CHANGED');
  if(!settled){
   const current=await inventory();
   check(failedPredecessor(before,current)&&current.every(r=>!busy.has(r.status)&&(!r.isActive||r.id===before.deploymentId)),'DIRECT_PREVIOUS_LIVE_CONFLICT');
   check(same(before,await serving())&&await refRead()===previousRef,'DIRECT_LIVE_CHANGED');
  }
  if(probeOnly===true)return {state:'DB_PROVIDER_PROOF_PASS',sqlNamespace:sql.namespace,databaseIdentityDigest:sql.databaseIdentityDigest,backendTls:sql.backendTls};
  if(usePreparedSchema)check(sql.namespace==='EMPTY'&&sql.otherClientSessions===0,'DIRECT_CLEAN_PREPARED_STATE');
  if(prepareClean){
   check(sql.namespace==='OCCUPIED'&&sql.otherClientSessions===0,'DIRECT_CLEAN_SOURCE_STATE');
   const checkPriorWriter=async()=>{
    const current=await inventory();
    check(same(before,await serving())&&await refRead()===previousRef&&failedPredecessor(before,current)&&
     current.every(r=>!busy.has(r.status)&&(!r.isActive||r.id===before.deploymentId)),
     'DIRECT_CLEAN_WRITER_FENCE');
   };
   await prepareClean(checkPriorWriter);
   await checkPriorWriter();
  }
  const update=await git('PATCH','/git/refs/heads/'+target.branch,{sha:candidate,force:false});
  check(update?.ref===ref&&update.object?.sha===candidate&&await refRead()===candidate,'DIRECT_PROMOTE_UNKNOWN');
  // One FF only. Failed or uncertain native delivery is reported, not replayed.
  for(let i=0;i<attempts;i++){
   await wait();
   let current;
   try{current=await inventory();}
   catch(error){if(error?.message==='DIRECT_INVENTORY_CHANGED')continue;throw error;}
   const failed=current.filter(r=>r.commitSha===candidate&&['FAILED','CANCELLED'].includes(r.status));
   check(!failed.length,'DIRECT_NATIVE_DEPLOY_FAILED');
   check(current.every(r=>!busy.has(r.status)||r.commitSha===candidate),'DIRECT_COMPETING_EXECUTOR');
   const observed=await serving();
   if(observed.commitSha===candidate&&observed.converged&&BigInt(observed.generation)>BigInt(before.generation)){
    const active=current.filter(r=>r.isActive);
    check(active.length===1&&active[0].id===observed.deploymentId&&active[0].commitSha===candidate,'DIRECT_COMPETING_EXECUTOR');
    check(await refRead()===candidate,'DIRECT_REF_CONFLICT');
    const r=await ready();
    if(r?.status===200&&r.body?.status==='ready'&&r.body?.profile==='iam-r1-direct'&&r.body?.backup==='DEFERRED'){
     if(restoreVault)await restoreVault();
     return {state:'READY',sourceSha:candidate,deploymentId:observed.deploymentId,generation:observed.generation,sqlNamespace:sql.namespace,backendTls:sql.backendTls,...(restoreVault?{vault:'RESTORED'}:{})};
    }
    check(r?.status===503&&r.body?.status==='not_ready','DIRECT_READINESS_UNCONFIRMED');
   }else check(observed.commitSha===previousLive||observed.commitSha===candidate,'DIRECT_UNEXPECTED_LIVE');
  }
  throw Error('DIRECT_DELIVERY_PENDING');
 }
 return Object.freeze({run});
}
