// Private DEPLOY-GATEWAY-01 control; caller holds existing authority lock.
export function createGatewayControl({storePort,profile,sourceSha,authorizeOwner,validateAdmission,validatePrevious,inspectDelivery,confirmServing,effect,retireAdmission,clock=()=>Date.now()}){
 const fail=c=>{throw Error(c)},require=(v,c='GATEWAY_STATE_CONFLICT')=>{if(!v)fail(c)};
 const exact=(v,k)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.prototype.hasOwnProperty.call(v,x));
 const canon=v=>Array.isArray(v)?'['+v.map(canon).join(',')+']':v&&typeof v==='object'?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canon(v[k])).join(',')+'}':JSON.stringify(v);
 const same=(a,b)=>canon(a)===canon(b),hash=v=>storePort.sha256(canon(v));
 const id=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,180}$/.test(v);
 const sha=(v,n=40)=>typeof v==='string'&&new RegExp('^[a-f0-9]{'+n+'}$').test(v);
 const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v);
 const holder=v=>typeof v==='string'&&/^[1-9][0-9]{0,20}$/.test(v);
 const gen=v=>typeof v==='string'&&/^(0|[1-9][0-9]{0,19})$/.test(v);
 const greater=(a,b)=>gen(a)&&gen(b)&&(a.length>b.length||a.length===b.length&&a>b);
 const key='gas7.mvp.gateway.v1',admissionKey='gas7.mvp.deployAdmission.v1',settlementKey='gas7.mvp.deploySettlement.v1',markerKey='gas7.mvp.greenfieldDelivery.v1';
 const stages=['CONFIGURE','ADMISSION','CLAIM','PROMOTE','DELIVERY','SETTLEMENT','FINISH','READY'];
 const planKeys=['version','server','mode','operationId','targetRef','scope','epoch','sourceSha','runtimeSha','appSha','authorityDigest','identityDigest','profileDigest','planDigest','auto','previous','deliveryMode','releaseRef','database','startupOperationId','drainEvidenceRef','deliveryEvidenceRef','promotionEvidenceRef','cutoverEvidenceRef','installationAuthorizationRef','validUntil','backupDigest'];
 const profileKeys=['version','database','scope','epoch','audience','endpoint','targetRef','readerSubject','machineSubject','machineAudience','buildPolicy','ratePolicies','javaPath','classpath'];
 function read(k){const raw=storePort.get(k);if(raw===null)return null;try{return JSON.parse(raw)}catch{fail('GATEWAY_PRIVATE_STATE_INVALID')}}
 function write(k,v){const raw=JSON.stringify(v);require(raw.length<=8000,'GATEWAY_PRIVATE_STATE_TOO_LARGE');storePort.set(k,raw);require(storePort.get(k)===raw,'GATEWAY_PRIVATE_WRITE_UNKNOWN')}
 function load(){const s=read(key);if(s!==null)require(exact(s,['version','plan','holder','journal','receipt'])&&s.version===1&&(s.holder===null||holder(s.holder)),'GATEWAY_PRIVATE_STATE_INVALID');return s}
 function missingOnly(k,v){const old=read(k);if(old!==null){require(same(old,v));return}write(k,v)}
 const pin=p=>({version:1,server:p.server,mode:p.mode,operationId:p.operationId,targetRef:p.targetRef,sourceSha:p.sourceSha,planDigest:p.planDigest});
 function ownerDigest(current,credential){
  const o=authorizeOwner({current,credential});
  require(o&&id(o.uid)&&id(o.subject),'GATEWAY_OWNER_DENIED');
  return hash({uid:o.uid,subject:o.subject});
 }
 function checkPlan(p,expectedRuntime=sourceSha){
  require(exact(p,planKeys)&&p.version===1&&p.server==='P22'&&p.mode==='FIRST_INSTALL'&&p.auto===true&&p.runtimeSha===expectedRuntime&&p.targetRef===profile.targetRef&&p.scope===profile.authority.scope&&p.epoch===profile.authority.epoch&&sha(p.sourceSha)&&sha(p.appSha)&&sha(p.authorityDigest,64)&&sha(p.identityDigest,64)&&sha(p.profileDigest,64)&&sha(p.planDigest,64)&&p.deliveryMode==='GREENFIELD_AUTO'&&p.releaseRef==='refs/heads/'+profile.provider.branch&&p.releaseRef==='refs/heads/deploy/task26-hobby-context'&&p.backupDigest===null&&uuid(p.operationId)&&p.operationId[14]==='7'&&/[89ab]/.test(p.operationId[19])&&[p.database,p.startupOperationId,p.drainEvidenceRef,p.deliveryEvidenceRef,p.promotionEvidenceRef,p.cutoverEvidenceRef,p.installationAuthorizationRef].every(id)&&p.startupOperationId!==p.operationId&&Number.isSafeInteger(p.validUntil)&&exact(p.previous,['deploymentId','releaseId','generation','commitSha'])&&uuid(p.previous.deploymentId)&&uuid(p.previous.releaseId)&&gen(p.previous.generation)&&sha(p.previous.commitSha)&&p.previous.commitSha!==p.sourceSha,'GATEWAY_PLAN_INVALID');
  const {planDigest,...material}=p;require(hash(material)===planDigest,'GATEWAY_PLAN_DIGEST_CONFLICT');return p;
 }
 function checkProfile(p,x){
  require(exact(x,profileKeys)&&hash(x)===p.profileDigest&&x.version===1&&x.database===p.database&&x.scope===p.scope&&x.epoch===p.epoch&&x.targetRef===p.targetRef&&x.audience===profile.r1Audience&&x.machineSubject===profile.effectMachineSubject&&x.machineAudience===profile.effectMachineAudience&&id(x.readerSubject)&&x.readerSubject!==x.machineSubject&&x.readerSubject!==profile.authority.ownerSubject&&/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(x.endpoint)&&typeof x.javaPath==='string'&&x.javaPath.startsWith('/')&&x.javaPath.endsWith('/vendor/iam-attestation/jre/bin/java')&&x.classpath===x.javaPath.slice(0,-'jre/bin/java'.length)+'lib/*','GATEWAY_PROFILE_CONFLICT');
 }
 function admission(p){
  return {version:1,sourceSha:p.runtimeSha,targetRef:p.targetRef,scope:p.scope,epoch:p.epoch,operationId:p.operationId,commitSha:p.sourceSha,authorityDigest:p.authorityDigest,previous:p.previous,backupReceiptDigest:null,drainEvidenceRef:p.drainEvidenceRef,deliveryEvidenceRef:p.deliveryEvidenceRef,deliveryMode:'GREENFIELD_AUTO',releaseRef:p.releaseRef,promotionEvidenceRef:p.promotionEvidenceRef,cutoverEvidenceRef:p.cutoverEvidenceRef,installationAuthorizationRef:p.installationAuthorizationRef,database:p.database,startupOperationId:p.startupOperationId,validUntil:p.validUntil};
 }
 function virgin(current,p){
  const r=current.record,a=r.authority,o=a.accounts[0];
  return current.digest===p.authorityDigest&&r.sequence===1&&r.previous==='0'.repeat(64)&&a.securityRevision==='0'&&a.accounts.length===1&&o.role==='OWNER'&&o.subject===profile.authority.ownerSubject&&!o.blocked&&!a.installations.length&&!a.links.length;
 }
 function claimMatches(p,c){return c?.kind==='DEPLOY'&&c.operationId===p.operationId&&c.targetRef===p.targetRef&&c.binding==='deploy:'+p.sourceSha&&c.principal===profile.authority.ownerSubject&&c.floor?.scope===p.scope&&c.floor?.epoch===p.epoch&&c.floor?.sequence===1&&c.floor?.digest===p.authorityDigest}
 function markerMatches(p,m){return m?.version===1&&m.targetRef===p.targetRef&&m.scope===p.scope&&m.epoch===p.epoch&&m.operationId===p.operationId&&m.commitSha===p.sourceSha&&m.authorityDigest===p.authorityDigest&&m.deliveryEvidenceRef===p.deliveryEvidenceRef&&m.installationAuthorizationRef===p.installationAuthorizationRef&&m.database===p.database&&m.startupOperationId===p.startupOperationId&&m.startupReceiptId===p.startupOperationId}
 function checkedReceipt(s){
  if(s.receipt===null)return null;
  const r=s.receipt,p=s.plan;
  require(exact(r,['planDigest','claim','outcome','receiptId','delivery','startup','authorityDigest'])&&r.planDigest===p.planDigest&&claimMatches(p,r.claim)&&r.outcome==='PASS'&&id(r.receiptId)&&r.authorityDigest===p.authorityDigest&&r.startup?.operationId===p.startupOperationId&&r.startup?.parentOperationId===p.operationId&&r.startup?.authorityDigest===p.authorityDigest&&r.startup?.outcome==='SETTLED'&&r.startup?.receiptId===p.startupOperationId&&markerMatches(p,read(markerKey)),'GATEWAY_RECEIPT_CONFLICT');
  const t=read(settlementKey);if(t?.operationId===p.operationId)require(t.receiptId===r.receiptId&&t.outcome==='PASS'&&same(t.delivery,r.delivery),'GATEWAY_RECEIPT_CONFLICT');return r;
 }
 function observedDelivery(p){
  const v=inspectDelivery(null,null),d=v?.deployment,s=v?.serving;
  // The actual inspector's null lookup is adapted to read the current tuple.
  if(!s?.converged||d?.status!=='LIVE'||d.commitSha!==p.sourceSha)return null;
  const out={operationId:s.operationId,deploymentId:s.deploymentId,releaseId:s.observedReleaseId,generation:s.generation,commitSha:d.commitSha};
  require([out.operationId,out.deploymentId,out.releaseId].every(uuid)&&greater(out.generation,p.previous.generation)&&confirmServing(v,out),'GATEWAY_DELIVERY_CONFLICT');return out;
 }
 function observedStartup(p,st){
  const s=st.startupLast;
  if(!s)return null;
  require(s.parentOperationId===p.operationId&&s.claim?.operationId===p.startupOperationId&&s.claim.binding==='startup'&&s.claim.floor?.digest===p.authorityDigest&&s.outcome==='SETTLED'&&s.receiptId===p.startupOperationId,'GATEWAY_STARTUP_CONFLICT');
  return {operationId:p.startupOperationId,parentOperationId:p.operationId,authorityDigest:p.authorityDigest,outcome:'SETTLED',receiptId:s.receiptId};
 }
 function makeSettlement(p,d){return {version:1,sourceSha:p.runtimeSha,targetRef:p.targetRef,operationId:p.operationId,outcome:'PASS',receiptId:'deploy-'+p.operationId,delivery:d,deliveryEvidenceRef:p.deliveryEvidenceRef,rollback:null,rollbackEvidenceRef:null}}
 // Called immediately after the existing common-effect finish, under the
 // same authority lock and before admission retirement/automatic activation.
 function persistReceipt(terminal){
  const s=load();if(s===null||s.plan.operationId!==terminal?.claim?.operationId)return false;
  const p=s.plan,prior=checkedReceipt(s);if(prior){require(same({claim:prior.claim,outcome:prior.outcome,receiptId:prior.receiptId},terminal));return true}
  const a=read(admissionKey),t=read(settlementKey),last=effect.read().last;
  require(same(last,terminal)&&claimMatches(p,terminal.claim)&&terminal.outcome==='PASS'&&same(a,admission(p))&&t?.outcome==='PASS'&&t.receiptId===terminal.receiptId&&t.operationId===p.operationId&&t.deliveryEvidenceRef===p.deliveryEvidenceRef&&markerMatches(p,read(markerKey)),'GATEWAY_RECEIPT_CONFLICT');
  // The installed marker was written only after the actual startup settlement;
  // effect.finish now cleared startupLast. Its exact durable marker is evidence.
  const r={planDigest:p.planDigest,claim:terminal.claim,outcome:'PASS',receiptId:terminal.receiptId,delivery:t.delivery,startup:{operationId:p.startupOperationId,parentOperationId:p.operationId,authorityDigest:p.authorityDigest,outcome:'SETTLED',receiptId:p.startupOperationId},authorityDigest:p.authorityDigest};
  write(key,{...s,receipt:r});checkedReceipt(load());return true;
 }
 function activationAllowed(operationId){const s=load();return !s||s.plan.operationId!==operationId||checkedReceipt(s)!==null}
 function reconcileReceipt(s){
  if(s.receipt!==null){const r=checkedReceipt(s),a=read(admissionKey);if(a?.operationId===s.plan.operationId&&a.validUntil>clock())retireAdmission(s.plan.operationId);return r;}
  const last=effect.read().last;
  if(claimMatches(s.plan,last?.claim)&&last.outcome==='PASS'){
   // No replay of DEPLOY, only missing durable receipt from exact last/marker.
   persistReceipt(last);const r=checkedReceipt(load());retireAdmission(s.plan.operationId);return r;
  }return null;
 }
 function journalTransition(old,next,p){
  require(exact(next,['pin','stages'])&&same(next.pin,pin(p))&&next.stages&&typeof next.stages==='object'&&!Array.isArray(next.stages));
  const o=old?.stages??{},n=next.stages,changed=Object.keys(n).filter(k=>n[k]!==o[k]);
  require(changed.length===1&&Object.keys(o).every(k=>Object.prototype.hasOwnProperty.call(n,k))&&Object.keys(n).every(k=>stages.includes(k)&&['ATTEMPTED','COMPLETE'].includes(n[k])));
  const k=changed[0],i=stages.indexOf(k);
  require(stages.slice(0,i).every(x=>n[x]==='COMPLETE')&&stages.slice(i+1).every(x=>!Object.prototype.hasOwnProperty.call(n,x))&&(!o[k]||o[k]==='ATTEMPTED'&&n[k]==='COMPLETE'));
  if(n[k]==='ATTEMPTED')require(!['DELIVERY','READY'].includes(k));
 }
 // Explicit same-operation FIRST_INSTALL renewal; caller holds authority lock.
 // Persist the plan+journal first. An expired old admission cannot claim;
 // an exact repeated renewal completes the missing second write only.
 function renew(s,p,old,q,current,credential){
  require([sourceSha,'f4909c102dc0da4371ba22be852a3971a168bae3'].includes(old?.runtimeSha),'GATEWAY_RENEWAL_RUNTIME_CONFLICT');
  checkPlan(old,old.runtimeSha);
  const semantic=v=>Object.fromEntries(Object.entries(v).filter(([k])=>!['runtimeSha','validUntil','planDigest'].includes(k)));
  const now=clock(),duration=72*60*60*1000,fresh=same(s.plan,old);
  require(q.resumeHolder!==null&&same(semantic(old),semantic(p))&&old.validUntil<=now&&p.validUntil>now&&p.validUntil<=now+duration&&p.validUntil>old.validUntil&&(fresh?p.validUntil>=now+duration-300000:same(s.plan,p)),'GATEWAY_RENEWAL_PLAN_CONFLICT');
  const st=effect.read(),j=s.journal,a=read(admissionKey);
  const ids=[p.operationId,p.startupOperationId];
  require(s.receipt===null&&virgin(current,p)&&st.active===null&&st.startup===null&&st.startupLast===null&&!ids.includes(st.last?.claim?.operationId)&&read(markerKey)===null&&read(settlementKey)===null,'GATEWAY_RENEWAL_EFFECT_CONFLICT');
  require(j&&same(j.pin,pin(fresh?old:p))&&(same(j.stages,{CONFIGURE:'COMPLETE',ADMISSION:'COMPLETE'})||same(j.stages,{CONFIGURE:'COMPLETE',ADMISSION:'COMPLETE',CLAIM:'ATTEMPTED'}))&&same(a,admission(old)),'GATEWAY_RENEWAL_CHECKPOINT_CONFLICT');
  const next=admission(p);
  validateAdmission(current,credential,next);validatePrevious(next);
  if(fresh||s.holder!==q.holder)write(key,{...s,plan:p,holder:q.holder,journal:{...j,pin:pin(p)}});
  write(admissionKey,next);
  require(same(load().plan,p)&&same(read(admissionKey),next),'GATEWAY_RENEWAL_WRITE_UNKNOWN');
 }
 function dispatch(op,q,current,credential){
  const identity=ownerDigest(current,credential);
  if(op==='gas7.gatewayOpen'){
   const renewing=Object.prototype.hasOwnProperty.call(q,'renewalFrom');
   require(exact(q,['targetRef','plan','profile','holder','resumeHolder',...(renewing?['renewalFrom']:[])])&&holder(q.holder)&&(q.resumeHolder===null||holder(q.resumeHolder)));
   const p=checkPlan(q.plan);require(q.targetRef===p.targetRef&&p.identityDigest===identity,'GATEWAY_IDENTITY_CONFLICT');checkProfile(p,q.profile);
   let s=load();
   if(s===null){
    require(!renewing&&q.resumeHolder===null&&virgin(current,p)&&p.validUntil>clock()&&effect.read().active===null&&read(markerKey)===null&&read(admissionKey)===null&&read(settlementKey)===null,'GATEWAY_FIRST_INSTALL_CONFLICT');
    validateAdmission(current,credential,admission(p));validatePrevious(admission(p));
    s={version:1,plan:p,holder:q.holder,journal:null,receipt:null};write(key,s);
   }else{
    // A prior run can be replaced only by the explicitly approved same-plan
    // CI recovery after positive terminal GitHub run readback. The server
    // authenticates the same CI OWNER; it never expires a lease by timeout.
    require(s.holder===null||s.holder===q.holder||q.resumeHolder===s.holder,'GATEWAY_LEASE_BUSY');
    if(renewing&&(!same(s.plan,p)||!same(read(admissionKey),admission(p)))){
     renew(s,p,q.renewalFrom,q,current,credential);
     return {state:'OPEN',planDigest:p.planDigest};
    }
    require(same(s.plan,p),'GATEWAY_PLAN_CONFLICT');
    const r=reconcileReceipt(s);s=load();
    require(r!==null||virgin(current,p),'GATEWAY_AUTHORITY_CONFLICT');
    if(s.holder!==q.holder)write(key,{...s,holder:q.holder});
   }
   return {state:'OPEN',planDigest:p.planDigest};
  }
  let s=load();require(s!==null&&q.targetRef===s.plan.targetRef&&q.planDigest===s.plan.planDigest&&q.holder===s.holder&&holder(q.holder)&&identity===s.plan.identityDigest,'GATEWAY_LEASE_DENIED');
  const p=checkPlan(s.plan),r=reconcileReceipt(s);s=load();
  require(r!==null||virgin(current,p),'GATEWAY_AUTHORITY_CONFLICT');
  const basic=['targetRef','planDigest','holder'];
  if(op==='gas7.gatewayStatus'){
   require(exact(q,basic));
   const st=effect.read(),a=read(admissionKey),t=read(settlementKey),m=read(markerKey);
   if(a!==null&&(r===null||a.operationId===p.operationId))require(same(a,admission(p))||r!==null&&Number.isSafeInteger(a.validUntil)&&same({...a,validUntil:p.validUntil},admission(p)));
   if(m!==null)require(markerMatches(p,m));
   if(r!==null){
    // Retire missing-only admission after exact durable recovery, if finish's
    // final retirement acknowledgement was lost. No common effect replay.
    let currentDelivery=null;
    try{const actual=inspectDelivery(r.delivery.deploymentId,p.sourceSha);if(confirmServing(actual,r.delivery))currentDelivery=r.delivery;}catch{/* historical receipt is not a current deployment claim */}
    const normal=st.active;
    const normalPlaneActive=normal?.kind==='P22'&&normal.binding==='normal-plane'&&normal.targetRef===p.targetRef&&normal.principal===profile.effectMachineSubject&&normal.floor?.digest===current.digest;
    return {state:'INSTALLED',planDigest:p.planDigest,identityDigest:identity,currentAuthorityDigest:current.digest,receipt:r,journal:s.journal,admissionPresent:true,settlementPresent:true,installedOperationId:p.operationId,currentDelivery,normalPlaneActive};
   }
   if(st.active!==null)require(claimMatches(p,st.active),'GATEWAY_EFFECT_CONFLICT');
   let previousLive=false,providerIdle=false,delivery=null,startup=null;
   if(st.active===null||st.startupLast===null){
    try{validatePrevious(admission(p));previousLive=true;providerIdle=true}catch{/* not permission to promote */}
   }
   if(st.active!==null){delivery=observedDelivery(p);startup=observedStartup(p,st)}
   if(t!==null)require(delivery&&startup&&same(t,makeSettlement(p,delivery)),'GATEWAY_SETTLEMENT_CONFLICT');
   return {state:'PREPARING',planDigest:p.planDigest,identityDigest:identity,currentAuthorityDigest:current.digest,receipt:null,journal:s.journal,admissionPresent:a!==null,settlementPresent:t!==null,installedOperationId:m?.operationId??null,effectIdle:st.active===null,activeClaim:st.active,previousLive,providerIdle,delivery,startup};
  }
  if(op==='gas7.gatewayCheckpoint'){
   require(exact(q,[...basic,'expected','next'])&&same(q.expected,s.journal));
   journalTransition(s.journal,q.next,p);write(key,{...s,journal:q.next});return {state:'SAVED',journal:q.next};
  }
  if(op==='gas7.gatewayAdmission'){
   require(exact(q,basic)&&r===null&&p.validUntil>clock()&&effect.read().active===null&&read(markerKey)===null&&s.journal?.stages?.CONFIGURE==='COMPLETE'&&s.journal?.stages?.ADMISSION==='ATTEMPTED','GATEWAY_ADMISSION_NOT_QUALIFIED');
   const a=admission(p);validateAdmission(current,credential,a);validatePrevious(a);missingOnly(admissionKey,a);return {state:'ADMITTED'};
  }
  if(op==='gas7.gatewaySettlement'){
   require(exact(q,basic)&&r===null&&s.journal?.stages?.SETTLEMENT==='ATTEMPTED'&&same(read(admissionKey),admission(p)),'GATEWAY_SETTLEMENT_NOT_QUALIFIED');
   const st=effect.read();require(claimMatches(p,st.active));
   const d=observedDelivery(p),startup=observedStartup(p,st);require(d&&startup,'GATEWAY_SETTLEMENT_NOT_QUALIFIED');
   const t=makeSettlement(p,d);missingOnly(settlementKey,t);return {state:'SETTLED',receiptId:t.receiptId};
  }
  if(op==='gas7.gatewayClose'){
   require(exact(q,basic));write(key,{...s,holder:null});return {state:'CLOSED'};
  }
  fail('GATEWAY_OPERATION_DENIED');
 }
 return Object.freeze({dispatch,persistReceipt,activationAllowed});
}
