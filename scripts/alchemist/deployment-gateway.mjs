// DEPLOY-GATEWAY-01 / isolated source candidate; protected ports require actual authorization.
function gatewayModule(){
 class GatewayError extends Error{}
 const fail=c=>{throw new GatewayError(c)},check=(v,c)=>{if(!v)fail(c)};
 const safeErrorCode=c=>typeof c==='string'&&(/^GATEWAY_[A-Z_]{1,90}$/.test(c)||['COMMON_EFFECT_BUSY','GAS7_OPERATION_DENIED','GAS7_STATE_CONFLICT','GAS7_OPERATION_UNAVAILABLE','GAS7_BINDING_REQUIRED'].includes(c));
 const protectedGatewayError=c=>new GatewayError(safeErrorCode(c)?c:'GATEWAY_EXTERNAL_STATE_UNKNOWN');
 const requirePort=(p,names)=>check(p&&names.every(k=>typeof p[k]==='function'),'GATEWAY_PROTECTED_PORT_REQUIRED');
 const exact=(v,k)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.hasOwn(v,x));
 const canon=v=>Array.isArray(v)?'['+v.map(canon).join(',')+']':v&&typeof v==='object'?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canon(v[k])).join(',')+'}':JSON.stringify(v);
 const eq=(a,b)=>canon(a)===canon(b),hex=(v,n=40)=>typeof v==='string'&&new RegExp('^[a-f0-9]{'+n+'}$').test(v),id=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,180}$/.test(v);
 const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v),uuid7=v=>uuid(v)&&v[14]==='7'&&/[89ab]/.test(v[19]);
 const tuple=(v,d=false)=>exact(v,d?['operationId','deploymentId','releaseId','generation','commitSha']:['deploymentId','releaseId','generation','commitSha'])&&(!d||uuid(v.operationId))&&uuid(v.deploymentId)&&uuid(v.releaseId)&&typeof v.generation==='string'&&/^(0|[1-9][0-9]{0,19})$/.test(v.generation)&&hex(v.commitSha);
 const envKeys=Object.freeze(['P22_MVP_PROFILE_JSON','P22_STAGE26_DATABASE_URL','P22_GREENFIELD_COMMIT_SHA','P22_GREENFIELD_FIRST_START']);
 const profileKeys=['version','database','scope','epoch','audience','endpoint','targetRef','readerSubject','machineSubject','machineAudience','buildPolicy','ratePolicies','javaPath','classpath'];
 const firstStages=Object.freeze(['CONFIGURE','ADMISSION','CLAIM','PROMOTE','DELIVERY','SETTLEMENT','FINISH','READY']);
 const firstWrites=Object.freeze(['CONFIGURE','ADMISSION','CLAIM','PROMOTE','SETTLEMENT','FINISH']);
 function validatePlan(p){
  check(p?.version===1&&['GAS7','P22'].includes(p.server)&&['FIRST_INSTALL','UPDATE','REDEPLOY','RECOVERY'].includes(p.mode)&&uuid7(p.operationId)&&[p.targetRef,p.scope,p.epoch].every(id)&&[p.sourceSha,p.runtimeSha].every(v=>hex(v))&&[p.authorityDigest,p.identityDigest,p.profileDigest,p.planDigest].every(v=>hex(v,64)),'GATEWAY_PLAN_INVALID');
  check(p.auto===(p.server==='P22'),'GATEWAY_AUTO_POLICY');
  if(p.mode!=='FIRST_INSTALL')check(hex(p.backupDigest,64)&&id(p.drainEvidenceRef)&&id(p.rollbackEvidenceRef),'GATEWAY_BACKUP_REQUIRED');
  if(p.mode==='RECOVERY')check(id(p.recoveryEvidenceRef)&&p.recoveryAuthorized===true,'GATEWAY_RECOVERY_REQUIRED');
  if(p.server==='P22'){
   check(tuple(p.previous)&&hex(p.appSha),'GATEWAY_P22_PIN_INVALID');
   if(p.mode==='FIRST_INSTALL')check(p.deliveryMode==='GREENFIELD_AUTO'&&p.releaseRef==='refs/heads/deploy/task26-hobby-context'&&p.previous.commitSha!==p.sourceSha&&id(p.database)&&id(p.startupOperationId)&&p.startupOperationId!==p.operationId&&[p.drainEvidenceRef,p.deliveryEvidenceRef,p.promotionEvidenceRef,p.cutoverEvidenceRef,p.installationAuthorizationRef].every(id)&&Number.isSafeInteger(p.validUntil)&&p.backupDigest===null,'GATEWAY_GREENFIELD_PLAN_INVALID');
   else if(p.mode==='UPDATE')check(p.deliveryMode==='ONREZA_AUTO'&&p.releaseRef==='refs/heads/release/protocol22'&&p.previous.commitSha!==p.sourceSha,'GATEWAY_P22_EXISTING_ROUTE_REQUIRED');
   else check(p.deliveryMode==='EXISTING_AUTHORIZED_RECOVERY'&&p.releaseRef==='refs/heads/release/protocol22'&&p.recoveryAuthorized===true&&id(p.recoveryEvidenceRef),'GATEWAY_P22_RECOVERY_ROUTE_REQUIRED');
  }else{
   check(hex(p.installerSha)&&['INSTALL','RESUME','ACTIVATE_EXISTING'].includes(p.installerMode)&&hex(p.candidateHash,64)&&hex(p.provisioningDigest,64),'GATEWAY_GAS7_PIN_INVALID');
   if(['REDEPLOY','RECOVERY'].includes(p.mode))check(p.installerMode!=='INSTALL','GATEWAY_IMMUTABLE_VERSION_REQUIRED');
  }return p;
 }
 const pin=p=>({version:1,server:p.server,mode:p.mode,operationId:p.operationId,targetRef:p.targetRef,sourceSha:p.sourceSha,planDigest:p.planDigest});
 function qualification(p,s){
  check(s?.authorized===true&&s.credentialsVerified===true&&['planDigest','targetRef','scope','epoch','sourceSha','runtimeSha','authorityDigest','identityDigest','profileDigest','auto'].every(k=>s[k]===p[k]),'GATEWAY_PROTECTED_QUALIFICATION_REQUIRED');
  if(p.mode!=='FIRST_INSTALL')check(['backupDigest','drainEvidenceRef','rollbackEvidenceRef'].every(k=>s[k]===p[k]),'GATEWAY_BACKUP_CONFLICT');
  if(p.mode==='RECOVERY'||p.server==='P22'&&p.mode==='REDEPLOY')check(s.recoveryEvidenceRef===p.recoveryEvidenceRef&&s.recoveryAuthorized===true,'GATEWAY_RECOVERY_CONFLICT');
  if(p.server==='P22')check(s.providerBindingVerified===true&&s.appSha===p.appSha&&s.releaseRef===p.releaseRef&&eq(s.previous,p.previous),'GATEWAY_PROVIDER_CONFLICT');
  if(p.server==='P22'&&p.mode==='FIRST_INSTALL'){
   const r=s.durableReceipt;
   if(r!==undefined&&r!==null)check(r.planDigest===p.planDigest&&r.outcome==='PASS'&&validClaim(p,r.claim)&&r.authorityDigest===p.authorityDigest&&r.startup?.operationId===p.startupOperationId&&r.startup?.parentOperationId===p.operationId&&r.startup?.receiptId===p.startupOperationId&&r.startup?.outcome==='SETTLED'&&r.delivery?.commitSha===p.sourceSha&&s.installedOperationId===p.operationId,'GATEWAY_DURABLE_RECEIPT_CONFLICT');
   else check(s.previousWriterFenced===true&&s.databaseVerified===true&&s.virginAuthority===true&&s.startupOperationId===p.startupOperationId&&(s.installedOperationId===null||s.installedOperationId===p.operationId),'GATEWAY_GREENFIELD_QUALIFICATION_REQUIRED');
  }
  return s;
 }
 function greenfieldAdmission(p){
  validatePlan(p);check(p.server==='P22'&&p.mode==='FIRST_INSTALL','GATEWAY_GREENFIELD_PLAN_INVALID');
  return {version:1,sourceSha:p.runtimeSha,targetRef:p.targetRef,scope:p.scope,epoch:p.epoch,operationId:p.operationId,commitSha:p.sourceSha,authorityDigest:p.authorityDigest,previous:p.previous,backupReceiptDigest:null,drainEvidenceRef:p.drainEvidenceRef,deliveryEvidenceRef:p.deliveryEvidenceRef,deliveryMode:'GREENFIELD_AUTO',releaseRef:p.releaseRef,promotionEvidenceRef:p.promotionEvidenceRef,cutoverEvidenceRef:p.cutoverEvidenceRef,installationAuthorizationRef:p.installationAuthorizationRef,database:p.database,startupOperationId:p.startupOperationId,validUntil:p.validUntil};
 }
 const validClaim=(p,c)=>c?.kind==='DEPLOY'&&c.targetRef===p.targetRef&&c.operationId===p.operationId&&c.binding==='deploy:'+p.sourceSha&&id(c.principal)&&c.floor?.scope===p.scope&&c.floor?.epoch===p.epoch&&c.floor?.sequence===1&&c.floor?.digest===p.authorityDigest;
 function greenfieldSettlement(p,e){
  greenfieldAdmission(p);check(e?.verified===true&&e.deliveryEvidenceRef===p.deliveryEvidenceRef&&id(e.receiptId)&&tuple(e.delivery,true)&&e.delivery.commitSha===p.sourceSha&&BigInt(e.delivery.generation)>BigInt(p.previous.generation)&&e.converged===true&&e.live===true&&e.startup?.operationId===p.startupOperationId&&e.startup.parentOperationId===p.operationId&&e.startup.authorityDigest===p.authorityDigest&&e.startup.outcome==='SETTLED'&&e.startup.receiptId===p.startupOperationId,'GATEWAY_DELIVERY_EVIDENCE_REQUIRED');
  return {version:1,sourceSha:p.runtimeSha,targetRef:p.targetRef,operationId:p.operationId,outcome:'PASS',receiptId:e.receiptId,delivery:e.delivery,deliveryEvidenceRef:p.deliveryEvidenceRef,rollback:null,rollbackEvidenceRef:null};
 }
 // In-memory only; authoritative custodian must verify material/digest and actual DB.
 function resolveP22Environment(p,m){
  greenfieldAdmission(p);const x=m?.profile;
  check(m?.verified===true&&m.planDigest===p.planDigest&&m.database===p.database&&m.profileDigest===p.profileDigest&&exact(x,profileKeys)&&x.version===1&&x.database===p.database&&x.scope===p.scope&&x.epoch===p.epoch&&x.targetRef===p.targetRef&&[x.audience,x.readerSubject,x.machineSubject].every(id)&&x.readerSubject!==x.machineSubject&&typeof x.machineAudience==='string'&&x.machineAudience.length>0&&x.machineAudience.length<=512&&/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(x.endpoint)&&typeof x.javaPath==='string'&&x.javaPath.startsWith('/')&&x.javaPath.endsWith('/vendor/iam-attestation/jre/bin/java')&&x.classpath===x.javaPath.slice(0,-'jre/bin/java'.length)+'lib/*'&&typeof m.databaseUrl==='string'&&/^postgres(?:ql)?:\/\//.test(m.databaseUrl),'GATEWAY_P22_MATERIAL_REQUIRED');
  return {P22_MVP_PROFILE_JSON:JSON.stringify(x),P22_STAGE26_DATABASE_URL:m.databaseUrl,P22_GREENFIELD_COMMIT_SHA:p.sourceSha,P22_GREENFIELD_FIRST_START:p.startupOperationId};
 }
 function createMissingConfiguration({resolveMaterial,readEnvironment,writeMissingAtomically,assertNoIndependentAuto}){
  requirePort({resolveMaterial,readEnvironment,writeMissingAtomically,assertNoIndependentAuto},['resolveMaterial','readEnvironment','writeMissingAtomically','assertNoIndependentAuto']);
  async function inspect(p){
   const want=resolveP22Environment(p,await resolveMaterial(p)),actual=await readEnvironment(p);
   check(actual&&envKeys.every(k=>Object.hasOwn(actual,k)),'GATEWAY_ENV_READ_UNKNOWN');
   const missing=[];for(const k of envKeys){if(actual[k]===null)missing.push(k);else if(k==='P22_MVP_PROFILE_JSON'){let x;try{x=JSON.parse(actual[k])}catch{fail('GATEWAY_ENV_CONFLICT')}check(eq(x,JSON.parse(want[k])),'GATEWAY_ENV_CONFLICT');}else check(actual[k]===want[k],'GATEWAY_ENV_CONFLICT');}
   return {want,missing};
  }
  return Object.freeze({async read(p){return (await inspect(p)).missing.length?'MISSING':'COMPLETE';},async write(p){
   const {want,missing}=await inspect(p);if(!missing.length)return;
   check(await assertNoIndependentAuto(p)===true,'GATEWAY_ENV_AUTO_UNSAFE');
   await writeMissingAtomically(p,Object.fromEntries(missing.map(k=>[k,want[k]])),missing);
   check((await inspect(p)).missing.length===0,'GATEWAY_ENV_WRITE_UNKNOWN');
  }});
 }
 // Private typed slots. Only a genuinely authorized current-authority
 // exclusive custody port may bind this code. No public/generic setter.
 function createGreenfieldRecords({withAuthorizedCurrent,store,clock=()=>Date.now()}){
  requirePort({withAuthorizedCurrent,clock},['withAuthorizedCurrent','clock']);requirePort(store,['get','set']);
  const A='gas7.mvp.deployAdmission.v1',S='gas7.mvp.deploySettlement.v1';
  const read=k=>{const raw=store.get(k);if(raw===null)return null;try{return JSON.parse(raw)}catch{fail('GATEWAY_RECORD_CONFLICT')}};
  const put=(k,v)=>{const prior=read(k);if(prior!==null){check(eq(prior,v),'GATEWAY_RECORD_CONFLICT');return;}const raw=JSON.stringify(v);store.set(k,raw);check(store.get(k)===raw,'GATEWAY_RECORD_WRITE_UNKNOWN');};
  return Object.freeze({
   admission:p=>withAuthorizedCurrent(p,s=>{qualification(p,s);const v=greenfieldAdmission(p),a=read(A);if(a!==null)check(eq(a,v)||s.installedOperationId===p.operationId&&Number.isSafeInteger(a.validUntil)&&a.validUntil<=clock()&&eq({...a,validUntil:v.validUntil},v),'GATEWAY_RECORD_CONFLICT');return a===null?'MISSING':'COMPLETE';}),
   putAdmission:p=>withAuthorizedCurrent(p,s=>{qualification(p,s);check(s.effectIdle===true&&s.installedOperationId===null&&s.previousLive===true&&s.providerIdle===true&&p.validUntil>clock(),'GATEWAY_ADMISSION_NOT_QUALIFIED');put(A,greenfieldAdmission(p));}),
   settlement:(p,e)=>withAuthorizedCurrent(p,s=>{qualification(p,s);const v=greenfieldSettlement(p,e),a=read(S);if(a!==null)check(eq(a,v),'GATEWAY_RECORD_CONFLICT');return a===null?'MISSING':'COMPLETE';}),
   putSettlement:(p,e)=>withAuthorizedCurrent(p,s=>{qualification(p,s);check(eq(read(A),greenfieldAdmission(p))&&validClaim(p,s.activeClaim)&&s.deliveryVerified===true&&eq(s.deliveryEvidence,e),'GATEWAY_SETTLEMENT_NOT_QUALIFIED');put(S,greenfieldSettlement(p,e));})
  });
 }
 // Exact current v11 HTTP contract; no credential export, no POST retry.
 function createGas7Broker({endpoint,ownerToken,request=fetch}){
  check(typeof endpoint==='string'&&/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(endpoint)&&typeof ownerToken==='function','GATEWAY_GAS7_ENDPOINT_INVALID');
  async function call(operation,parameters){try{
   const credential=await ownerToken();check(typeof credential==='string'&&credential.length>0&&credential.length<=32768,'GATEWAY_OWNER_TOKEN_REQUIRED');
   let r=await request(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({version:1,operation,parameters,credential}),redirect:'manual',signal:AbortSignal.timeout(300000)});
   for(let i=0;[302,303].includes(r.status);i++){const u=new URL(r.headers.get('location'));check(i<3&&u.protocol==='https:'&&u.hostname==='script.googleusercontent.com'&&!u.port&&!u.username&&!u.password,'GATEWAY_GAS7_REDIRECT_DENIED');r=await request(u.href,{method:'GET',redirect:'manual',signal:AbortSignal.timeout(300000)});}
   check(r.status===200&&r.headers.get('content-type')?.includes('application/json'),'GATEWAY_GAS7_RESPONSE_UNKNOWN');const v=await r.json();if(v?.ok!==true||v.status!==200){if(safeErrorCode(v?.error?.code))fail(v.error.code);fail('GATEWAY_GAS7_OPERATION_NOT_CONFIRMED')}return v.result;
  }catch(e){if(e instanceof GatewayError)throw e;fail('GATEWAY_GAS7_OPERATION_NOT_CONFIRMED')}}
  return Object.freeze({claim:p=>call('gas7.effectClaim',{targetRef:p.targetRef,operationId:p.operationId,binding:'deploy:'+p.sourceSha}),status:p=>call('gas7.effectStatus',{targetRef:p.targetRef,operationId:p.operationId}),finish:(p,claim,receiptId)=>call('gas7.effectFinish',{targetRef:p.targetRef,claim,outcome:'PASS',receiptId}),control:(op,q)=>{check(['gas7.gatewayOpen','gas7.gatewayStatus','gas7.gatewayCheckpoint','gas7.gatewayAdmission','gas7.gatewaySettlement','gas7.gatewayClose'].includes(op),'GATEWAY_OPERATION_DENIED');return call(op,q)}});
 }
 // Exact GitHub source route; only an existing authorized exclusive writer
 // may supply request(). No force, no provider deploy POST. The existing
 // target-exclusive lease protects the read/FF/readback sequence.
 function createGitHubServingAdapter({request}){
  requirePort({request},['request']);
  const root='https://api.github.com/repos/luxhypnomaster/sulfi-hypnotherapy';
  const readRef=async p=>{greenfieldAdmission(p);const v=await request('GET',root+'/git/ref/'+p.releaseRef.slice(5));check(v?.ref===p.releaseRef&&hex(v.object?.sha),'GATEWAY_SERVING_REF_UNKNOWN');return v.object.sha;};
  const isFastForward=async p=>{const v=await request('GET',root+'/compare/'+p.previous.commitSha+'...'+p.sourceSha);return v?.status==='ahead'&&v.behind_by===0&&v.ahead_by>0&&v.merge_base_commit?.sha===p.previous.commitSha;};
  return Object.freeze({readRef,isFastForward,async fastForward(p,v){
   check(eq(v,{expected:p.previous.commitSha,head:p.sourceSha,force:false})&&await readRef(p)===v.expected&&await isFastForward(p),'GATEWAY_PROMOTION_DENIED');
   await request('PATCH',root+'/git/refs/'+p.releaseRef.slice(5),{sha:v.head,force:false});
   check(await readRef(p)===v.head,'GATEWAY_PROMOTION_UNKNOWN');
  }});
 }
 function createP22FirstInstallAdapter({custody,configuration,records,gas,git,provider,clock=()=>Date.now()}){
  requirePort(custody,['inspect']);requirePort(configuration,['read','write']);requirePort(records,['admission','putAdmission','settlement','putSettlement']);requirePort(gas,['claim','status','finish']);requirePort(git,['readRef','isFastForward','fastForward']);requirePort(provider,['readDelivery','readReady']);requirePort({clock},['clock']);
  const q=async p=>qualification(p,await custody.inspect(p));
  async function claimStatus(p,s){
   if(s.effectIdle===true&&s.installedOperationId===null&&!s.activeClaim&&!s.terminalClaim)return {state:'MISSING'};
   const v=await gas.status(p);check(validClaim(p,v?.claim),'GATEWAY_DEPLOY_CLAIM_CONFLICT');
   if(v.state==='ACTIVE'&&eq(v.claim,s.activeClaim))return {state:'COMPLETE',claim:v.claim,terminal:false};
   if(v.state==='SETTLED'&&v.receipt?.outcome==='PASS'&&eq(v.receipt.claim,v.claim)&&eq(s.terminalClaim,v.claim))return {state:'COMPLETE',claim:v.claim,terminal:true,receiptId:v.receipt.receiptId};
   fail('GATEWAY_DEPLOY_CLAIM_UNKNOWN');
  }
  async function delivery(p){const e=await provider.readDelivery(p);if(e?.state==='PENDING')return {state:'PENDING'};check(e?.state==='COMPLETE','GATEWAY_DELIVERY_UNKNOWN');return {state:'COMPLETE',e,settlement:greenfieldSettlement(p,e)};}
  return Object.freeze({stages:firstStages,mutating:firstWrites,qualify:q,readQualifies:true,
   beforeObserve:typeof provider.nativeObservation==='function'?(stage,p)=>provider.nativeObservation(stage,p):undefined,
   async read(stage,p){const s=await q(p);if(s.durableReceipt&&stage!=='READY')return 'COMPLETE';switch(stage){
    case 'CONFIGURE':return configuration.read(p);
    case 'ADMISSION':return records.admission(p);
    case 'CLAIM':return (await claimStatus(p,s)).state;
    case 'PROMOTE':{const c=await claimStatus(p,s),r=await git.readRef(p);check(c.state==='COMPLETE','GATEWAY_CLAIM_REQUIRED');if(r===p.sourceSha)return 'COMPLETE';check(!c.terminal&&r===p.previous.commitSha&&s.previousLive===true&&s.providerIdle===true,'GATEWAY_SERVING_REF_CONFLICT');return 'MISSING';}
    case 'DELIVERY':return (await delivery(p)).state;
    case 'SETTLEMENT':{const d=await delivery(p);return d.state==='COMPLETE'?records.settlement(p,d.e):d.state;}
    case 'FINISH':{const c=await claimStatus(p,s),d=await delivery(p);if(d.state!=='COMPLETE')return d.state;check(c.state==='COMPLETE','GATEWAY_CLAIM_REQUIRED');if(c.terminal){check(c.receiptId===d.settlement.receiptId&&s.installedOperationId===p.operationId,'GATEWAY_FINISH_CONFLICT');return 'COMPLETE';}return 'MISSING';}
    case 'READY':{const v=await provider.readReady(p);if(v?.state==='PENDING')return 'PENDING';check(v?.state==='COMPLETE'&&v.ready===true&&v.commitSha===p.sourceSha&&v.authorityDigest===(s.durableReceipt?s.currentAuthorityDigest:p.authorityDigest)&&v.activationComplete===true&&v.authorizedChecks===true&&v.physicalDeviceChecks===false,'GATEWAY_READINESS_UNCONFIRMED');return 'COMPLETE';}
    default:fail('GATEWAY_STAGE_INVALID');
   }},
   async effect(stage,p){const s=await q(p);check(!s.durableReceipt,'GATEWAY_ALREADY_INSTALLED');switch(stage){
    case 'CONFIGURE':return configuration.write(p);
    case 'ADMISSION':return records.putAdmission(p);
    case 'CLAIM':{check(p.validUntil>clock(),'GATEWAY_CLAIM_ADMISSION_EXPIRED');check(s.effectIdle===true&&s.installedOperationId===null&&!s.activeClaim&&!s.terminalClaim&&s.previousLive===true&&s.providerIdle===true&&await records.admission(p)==='COMPLETE'&&await git.readRef(p)===p.previous.commitSha,'GATEWAY_CLAIM_PRECONDITION');check(validClaim(p,await gas.claim(p)),'GATEWAY_CLAIM_RECEIPT_UNKNOWN');return;}
    case 'PROMOTE':{const c=await claimStatus(p,s);check(c.state==='COMPLETE'&&!c.terminal&&s.previousLive===true&&s.providerIdle===true&&await git.readRef(p)===p.previous.commitSha&&await git.isFastForward(p)===true,'GATEWAY_PROMOTION_DENIED');return git.fastForward(p,{expected:p.previous.commitSha,head:p.sourceSha,force:false});}
    case 'SETTLEMENT':{const d=await delivery(p);check(d.state==='COMPLETE','GATEWAY_DELIVERY_UNKNOWN');return records.putSettlement(p,d.e);}
    case 'FINISH':{const c=await claimStatus(p,s),d=await delivery(p);check(c.state==='COMPLETE'&&!c.terminal&&d.state==='COMPLETE'&&await records.settlement(p,d.e)==='COMPLETE','GATEWAY_FINISH_DENIED');return gas.finish(p,c.claim,d.settlement.receiptId);}
    default:fail('GATEWAY_READ_ONLY_STAGE');
   }}
  });
 }
 // Reuse existing installer, not a second installer. The injected functions
 // are the existing authorized implementation and positive readback, not a
 // fallback or a new operation. Unbound modes are not operational.
 function createExistingLifecycleAdapter({qualify,readExisting,invokeExisting}){
  requirePort({qualify,readExisting,invokeExisting},['qualify','readExisting','invokeExisting']);
  return Object.freeze({stages:['EXISTING_INSTALLER','READY'],mutating:['EXISTING_INSTALLER'],qualify,read:readExisting,async effect(stage,p){check(stage==='EXISTING_INSTALLER','GATEWAY_READ_ONLY_STAGE');return invokeExisting(p);}});
 }
 // The journal port MUST provide a durable exclusive target lease and CAS.
 // Only an explicitly authorized resume may retry the missing FIRST_INSTALL
 // CLAIM or a positively missing PROMOTE once in this invocation; retain ATTEMPTED.
 async function runLifecycleInternal({plan,adapter,journal,wait=async()=>{},readAttempts=5,recoverClaim=false}){
  const p=validatePlan(plan),key=pin(p),first=p.server==='P22'&&p.mode==='FIRST_INSTALL',stages=first?firstStages:['EXISTING_INSTALLER','READY'];
  check(Number.isSafeInteger(readAttempts)&&readAttempts>=1&&readAttempts<=120&&typeof wait==='function','GATEWAY_READ_POLICY');
  check(journal&&['withExclusive','read','compareAndSet'].every(k=>typeof journal[k]==='function')&&adapter&&['qualify','read','effect'].every(k=>typeof adapter[k]==='function')&&eq(adapter.stages,stages)&&eq(adapter.mutating,first?firstWrites:['EXISTING_INSTALLER']),'GATEWAY_PROTECTED_PORT_REQUIRED');
  return journal.withExclusive(p.targetRef,async()=>{
   let current=await journal.read(key);
   if(current!==null){check(exact(current,['pin','stages'])&&eq(current.pin,key)&&current.stages&&Object.keys(current.stages).every(k=>stages.includes(k)&&['ATTEMPTED','COMPLETE'].includes(current.stages[k])),'GATEWAY_CHECKPOINT_CONFLICT');
    let gap=false;for(const k of stages){if(gap)check(!current.stages[k],'GATEWAY_CHECKPOINT_CONFLICT');if(current.stages[k]!=='COMPLETE')gap=true;}}
   if(recoverClaim===true)check(first&&current?.stages?.CONFIGURE==='COMPLETE'&&current.stages.ADMISSION==='COMPLETE'&&['ATTEMPTED','COMPLETE'].includes(current.stages.CLAIM),'GATEWAY_CLAIM_RECOVERY_STATE_CONFLICT');
   async function save(stage,status){const next={pin:key,stages:{...(current?.stages??{}),[stage]:status}};check(await journal.compareAndSet(key,current,next)===true&&eq(await journal.read(key),next),'GATEWAY_CHECKPOINT_WRITE_UNKNOWN');current=next;}
   const qualify=async()=>qualification(p,await adapter.qualify(p));
   async function observe(stage){for(let i=0;i<readAttempts;i++){
    const native=adapter.beforeObserve?await adapter.beforeObserve(stage,p):null;
    check(native===null||native==='PENDING'||native==='COMPLETE','GATEWAY_NATIVE_OBSERVATION_UNKNOWN');
    if(native!=='PENDING'){
     if(adapter.readQualifies!==true)await qualify();
     const v=await adapter.read(stage,p);check(['COMPLETE','MISSING','PENDING'].includes(v),'GATEWAY_READBACK_UNKNOWN');
     if(v!=='PENDING')return v;
     // Exact new native LIVE (or application READY) without the expected protected
     // receipt is a discrepancy, not an invitation to repeatedly query GAS7.
     if(native==='COMPLETE')fail('GATEWAY_'+stage+'_RECEIPT_UNCONFIRMED');
    }
    if(i+1<readAttempts)await wait(i+1,stage);
   }return 'PENDING';}
   for(const stage of stages){
    let state=await observe(stage);
    if(state==='COMPLETE'){if(current?.stages[stage]!=='COMPLETE')await save(stage,'COMPLETE');continue;}
    const retry=first&&recoverClaim===true&&state==='MISSING'&&current?.stages.CONFIGURE==='COMPLETE'&&current.stages.ADMISSION==='COMPLETE'&&((stage==='CLAIM'&&current.stages.CLAIM==='ATTEMPTED')||(stage==='PROMOTE'&&current.stages.CLAIM==='COMPLETE'&&current.stages.PROMOTE==='ATTEMPTED'));
    if(current?.stages[stage]&&!retry)fail('GATEWAY_'+stage+'_UNSETTLED');
    if(state!=='MISSING'||!adapter.mutating.includes(stage))fail('GATEWAY_'+stage+'_PENDING');
    await qualify();if(!retry)await save(stage,'ATTEMPTED');
    let effectError=null;
    try{await adapter.effect(stage,p);}catch(e){if(e instanceof GatewayError&&safeErrorCode(e.message))effectError=e;}
    try{state=await observe(stage);}catch(e){if(effectError&&e instanceof GatewayError)e.effectCode=effectError.message;throw e;}
    if(state!=='COMPLETE'){if(effectError)throw effectError;fail('GATEWAY_'+stage+'_UNSETTLED');}await save(stage,'COMPLETE');
   }return {...key,state:'READY',physicalDeviceChecks:false};
  });
 }
 // External custody exceptions may contain credentials, URLs or response bodies.
 async function runLifecycle(options){
  try{return await runLifecycleInternal(options)}catch(e){if(e instanceof GatewayError)throw e;fail('GATEWAY_EXTERNAL_STATE_UNKNOWN')}
 }
 // Composition entry for the already-authorized trusted runner, not a public
 // API or a credential loader. All custody and lease ports are mandatory.
 async function runP22FirstInstall({plan,custody,environment,records,gas7,github,provider,journal,wait,readAttempts,clock=()=>Date.now(),recoverClaim=false}){
  try{
   greenfieldAdmission(plan);
   const configuration=createMissingConfiguration(environment),gas=createGas7Broker(gas7),git=createGitHubServingAdapter(github);
   const adapter=createP22FirstInstallAdapter({custody,configuration,records,gas,git,provider,clock});
   return await runLifecycle({plan,adapter,journal,wait,readAttempts,recoverClaim});
  }catch(e){if(e instanceof GatewayError)throw e;fail('GATEWAY_EXTERNAL_STATE_UNKNOWN')}
 }
 return {validatePlan,qualification,greenfieldAdmission,greenfieldSettlement,resolveP22Environment,createMissingConfiguration,createGreenfieldRecords,createGas7Broker,createGitHubServingAdapter,createP22FirstInstallAdapter,createExistingLifecycleAdapter,runLifecycle,runP22FirstInstall,protectedGatewayError,envKeys,firstStages};
}
export const {validatePlan,qualification,greenfieldAdmission,greenfieldSettlement,resolveP22Environment,createMissingConfiguration,createGreenfieldRecords,createGas7Broker,createGitHubServingAdapter,createP22FirstInstallAdapter,createExistingLifecycleAdapter,runLifecycle,runP22FirstInstall,protectedGatewayError,envKeys,firstStages}=gatewayModule();
