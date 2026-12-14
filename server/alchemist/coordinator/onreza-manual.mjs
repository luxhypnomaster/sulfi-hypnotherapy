// GAS7-MVP-FINAL: native ONREZA transport, manual only, no public route.
// Pinned API: ONREZA/nrz-cli 8b998cba38c3690d53511026e1a90f2148946e00 api/openapi.json.
// Trusted private configuration; the caller must persist the exact intent/claim
// and use the real IAM OWNER verifier and effect fence. Never accept these from JSON.
// Inventory-only compatibility. The 32-hex value is opaque history, NEVER
// a commit pin. Do not reuse this predicate in delivery/receipt validators.
export function onrezaHistoricalCancelled(row){
  return row?.status==='CANCELLED'&&row.isActive===false&&row.isPreview===false&&
    typeof row.commitSha==='string'&&/^[0-9a-f]{32}$/.test(row.commitSha);
}
export function onrezaHistoricalUnreferenced({row,detail,scope,serving,releases,pinned=[],operations=[]}){
  const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x);
  if(!onrezaHistoricalCancelled(row)||!onrezaHistoricalCancelled(detail)||!uuid(row.id)||
    detail.id!==row.id||detail.commitSha!==row.commitSha||
    ![scope.projectId,scope.environmentId,scope.serviceId].every(uuid)||
    detail.projectId!==scope.projectId||detail.environmentId!==scope.environmentId||detail.serviceId!==scope.serviceId||
    ['projectId','environmentId','serviceId'].some(k=>Object.prototype.hasOwnProperty.call(row,k)&&row[k]!==detail[k])||
    !(detail.correlationId===null||uuid(detail.correlationId))||
    operations.some(x=>x!=null&&!uuid(x))||
    detail.correlationId!==null&&operations.includes(detail.correlationId))return false;
  // Serving schema includes member metadata (not just the top-level observed
  // deployment). Reject any exact reference to the opaque row/id in that tree.
  const refs=new Set([row.id,row.commitSha]);
  function contains(v){
    if(typeof v==='string')return refs.has(v);
    if(Array.isArray(v))return v.some(contains);
    if(v&&typeof v==='object')return Object.values(v).some(contains);
    return false;
  }
  if(detail.correlationId!==null)refs.add(detail.correlationId);
  if(!serving||serving.environmentId!==scope.environmentId||!serving.desired||!serving.observed||
    !Object.prototype.hasOwnProperty.call(serving.observed,'members')||
    contains(serving)||contains(pinned)||
    detail.correlationId!==null&&(detail.correlationId===serving.desired.operationId||
      detail.correlationId===serving.desired.pendingReason?.operationId))return false;
  // The documented limit=100 response must be complete on BOTH release and
  // composition cursors. No silent truncation or ignoring retained history.
  if(!Array.isArray(releases?.releases)||releases.releases.length>100||
    !Array.isArray(releases.compositions)||releases.compositions.length>100||
    releases.nextCursor!==null||releases.nextCompositionCursor!==null)return false;
  const ids=new Set();
  for(const r of releases.releases){
    if(!uuid(r?.releaseId)||!uuid(r.deploymentId)||ids.has(r.releaseId))return false;
    ids.add(r.releaseId);
  }
  for(const c of releases.compositions){
    if(!uuid(c?.compositionId)||ids.has(c.compositionId)||!Array.isArray(c.components)||c.components.length>1000)return false;
    ids.add(c.compositionId);
    if(c.components.some(x=>!uuid(x?.serviceId)||!uuid(x.deploymentId)||!uuid(x.runtimeReleaseId)))return false;
  }
  return !contains(releases);
}

export function createOnrezaManualControl({UrlFetchApp,profile,readCredential,admitEffect,clock=()=>Date.now()}){
  const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x);
  const uuid7=x=>uuid(x)&&x[14]==='7'&&/[89ab]/.test(x[19]);
  const sha=x=>typeof x==='string'&&/^[0-9a-f]{40}$/.test(x);
  const gen=x=>typeof x==='string'&&/^(0|[1-9][0-9]{0,19})$/.test(x);
  const greater=(a,b)=>gen(a)&&gen(b)&&(a.length>b.length||(a.length===b.length&&a>b));
  const fail=code=>{throw Error(code);};
  const p=Object.freeze({...profile});
  const actions=['recovery.redeploy','recovery.activate-release','release.update'];
  // This is the one approved P22 delivery channel, not a configurable branch picker.
  const fixedRelease=p.branch==='release/protocol22'&&
    ['release/protocol22','refs/heads/release/protocol22'].includes(p.sourceRef);
  if(![p.projectId,p.environmentId,p.serviceId,p.sourceId].every(uuid)||!sha(p.approvedCommitSha)||
     typeof p.branch!=='string'||!/^[A-Za-z0-9_./-]{1,50}$/.test(p.branch)||
     typeof p.sourceRef!=='string'||!p.sourceRef||
     typeof p.gitUrl!=='string'||!p.gitUrl||typeof p.rootDirectory!=='string'||
     typeof readCredential!=='function'||typeof admitEffect!=='function'||typeof UrlFetchApp?.fetch!=='function')fail('ONREZA_PROFILE_REQUIRED');
  function call(method,path,body,kind,credential){
    const c=credential===undefined?readCredential(kind):credential;
    if(typeof c!=='string'||!/^nrz_[A-Za-z0-9]{32}$/.test(c))fail('ONREZA_CREDENTIAL_UNAVAILABLE');
    const options={method,headers:{'X-API-Key':c,Accept:'application/json','Cache-Control':'no-cache'},
      followRedirects:false,validateHttpsCertificates:true,muteHttpExceptions:true};
    if(body!==undefined){options.contentType='application/json';options.payload=JSON.stringify(body);}
    let r;try{r=UrlFetchApp.fetch('https://api.onreza.ru'+path,options);}catch{fail('ONREZA_TRANSPORT_UNKNOWN');}
    const status=r.getResponseCode();
    if(status!==200&&status!==202)fail('ONREZA_HTTP_'+String(status));
    const raw=r.getContentText();
    if(typeof raw!=='string'||raw.length>1048576)fail('ONREZA_RESPONSE_UNKNOWN');
    try{return {status,value:JSON.parse(raw)};}catch{fail('ONREZA_RESPONSE_UNKNOWN');}
  }
  const envPath='/v1/environments/'+p.environmentId;
  function servingSnapshot(){
    const v=call('get',envPath+'/serving',undefined,'read').value,d=v?.desired,o=v?.observed;
    if(v?.environmentId!==p.environmentId||!d||!o||!gen(d.generation)||
       typeof d.phase!=='string'||typeof d.activeEverywhere!=='boolean'||typeof o.known!=='boolean'||
       !(d.operationId===null||uuid(d.operationId))||!(d.releaseId===null||uuid(d.releaseId))||
       !(o.releaseId===null||uuid(o.releaseId))||!(o.deploymentId===null||uuid(o.deploymentId)))fail('ONREZA_SERVING_UNKNOWN');
    return {raw:v,view:{observedAt:clock(),generation:d.generation,operationId:d.operationId,
      desiredReleaseId:d.releaseId,observedReleaseId:o.releaseId,deploymentId:o.deploymentId,
      phase:d.phase,known:o.known,activeEverywhere:d.activeEverywhere,
      converged:o.known&&d.activeEverywhere&&uuid(d.releaseId)&&d.releaseId===o.releaseId}};
  }
  function serving(){return servingSnapshot().view}
  function checkService(single){
    const v=call('get','/v1/projects/'+p.projectId+'/services',undefined,'read').value;
    if(!Array.isArray(v?.services))fail('ONREZA_SERVICE_UNKNOWN');
    const matches=v.services.filter(s=>s.serviceId===p.serviceId);
    if(matches.length!==1||(single&&v.services.length!==1))fail('ONREZA_SERVICE_SCOPE_MISMATCH');
    const s=matches[0];
    if(s.sourceType!=='GIT'||s.sourceId!==p.sourceId||s.sourceRef!==p.sourceRef||s.gitUrl!==p.gitUrl||
       s.rootDirectory!==p.rootDirectory||s.deletionRequestedAt!==null)fail('ONREZA_SERVICE_SOURCE_MISMATCH');
  }
  // The provider generation fence alone does not establish that an auto
  // build has not already been queued. Read the actual scoped project
  // deployment inventory before manual work; incomplete/changed inventory
  // is UNKNOWN, never permission to send. This is not a webhook lock.
  const building=new Set(['PENDING','QUEUED','BUILDING','UPLOADING','INGESTING','SMOKE_TESTING']);
  const settled=new Set(['SKIPPED','LIVE','STOPPED','FAILED','CANCELLED']);
  function assertDeliveryIdle({commitSha=null,environmentWide=false,expectedGeneration,operationId=null,startupOperationId=null,previousDeploymentId=null}){
    if(commitSha!==null&&!sha(commitSha)||!gen(expectedGeneration))fail('ONREZA_DELIVERY_UNKNOWN');
    checkService(environmentWide);
    const initial=servingSnapshot(),before=initial.view;
    if(!before.known||before.generation!==expectedGeneration)fail('ONREZA_DELIVERY_UNKNOWN');
    if(!before.converged){
      // A nonconverged desired release is not proof of failure. Only an
      // explicit retained-release recovery may proceed on exact terminal
      // provider evidence for the desired deployment; otherwise status only.
      if(!environmentWide||!uuid(before.desiredReleaseId))fail('ONREZA_DELIVERY_UNKNOWN');
      const releases=call('get',envPath+'/releases',undefined,'read').value;
      const matches=Array.isArray(releases?.releases)?releases.releases.filter(r=>r.releaseId===before.desiredReleaseId):[];
      if(matches.length!==1||!uuid(matches[0].deploymentId)||
        !['FAILED','CANCELLED'].includes(deploymentRead(matches[0].deploymentId).status))fail('ONREZA_DELIVERY_UNKNOWN');
    }
    const seen=new Set(),limit=100;
    let offset=0,total=null,historyReleases=null;const history=[];
    const pins=[p.approvedCommitSha,p.recoveryDeploymentId,p.recoveryReleaseId,p.recoveryCommitSha,previousDeploymentId,commitSha];
    const ops=[operationId,startupOperationId];
    for(let page=0;page<10;page++){
      const v=call('get','/v1/deployments/project/'+p.projectId+'?limit='+limit+'&offset='+offset+'&isPreview=false',undefined,'read').value;
      if(!Array.isArray(v?.deployments)||!Number.isSafeInteger(v.total)||v.total<0||
        v.total>1000||total!==null&&v.total!==total||v.deployments.length>limit||
        offset+v.deployments.length>v.total||offset<v.total&&v.deployments.length===0)
        fail('ONREZA_DELIVERY_UNKNOWN');
      total=v.total;
      for(const row of v.deployments){
        if(!uuid(row?.id)||seen.has(row.id)||row.isPreview!==false||
          (!sha(row.commitSha)&&!onrezaHistoricalCancelled(row))||typeof row.isActive!=='boolean'||
          !building.has(row.status)&&!settled.has(row.status))fail('ONREZA_DELIVERY_UNKNOWN');
        seen.add(row.id);
        if(!sha(row.commitSha)){
          const detail=call('get','/v1/deployments/'+row.id,undefined,'read').value;
          if(historyReleases===null)historyReleases=call('get',envPath+'/releases?limit=100',undefined,'read').value;
          if(!onrezaHistoricalUnreferenced({row,detail,scope:p,serving:initial.raw,releases:historyReleases,pinned:pins,operations:ops}))fail('ONREZA_DELIVERY_UNKNOWN');
          history.push({row,detail});continue;
        }
        const pending=building.has(row.status),sameLive=commitSha!==null&&
          row.commitSha===commitSha&&row.status==='LIVE'&&row.isActive;
        if(!pending&&!sameLive)continue;
        // The project list deliberately omits project/environment/service IDs.
        // Resolve only potentially conflicting rows through the existing
        // read-only detail endpoint; never infer target from branch name.
        const d=call('get','/v1/deployments/'+row.id,undefined,'read').value;
        if(d?.id!==row.id||d.projectId!==p.projectId||d.isPreview!==false||
          !uuid(d.environmentId)||!uuid(d.serviceId)||d.commitSha!==row.commitSha||
          d.status!==row.status||d.isActive!==row.isActive)fail('ONREZA_DELIVERY_UNKNOWN');
        if(d.environmentId!==p.environmentId||!environmentWide&&d.serviceId!==p.serviceId)continue;
        if(pending)fail('ONREZA_DELIVERY_IN_PROGRESS');
        if(sameLive)fail('ONREZA_DELIVERY_ALREADY_LIVE');
      }
      offset+=v.deployments.length;
      if(offset===total)break;
    }
    const final=servingSnapshot(),after=final.view;
    if(history.length){
      const releases=call('get',envPath+'/releases?limit=100',undefined,'read').value;
      if(JSON.stringify(releases)!==JSON.stringify(historyReleases))fail('ONREZA_DELIVERY_UNKNOWN');
      for(const {row,detail} of history){
        const d=call('get','/v1/deployments/'+row.id,undefined,'read').value;
        if(d?.correlationId!==detail.correlationId||!onrezaHistoricalUnreferenced({row,detail:d,scope:p,serving:final.raw,releases,pinned:pins,operations:ops}))fail('ONREZA_DELIVERY_UNKNOWN');
      }
      const stable=servingSnapshot();
      if(JSON.stringify(stable.raw)!==JSON.stringify(final.raw))fail('ONREZA_DELIVERY_UNKNOWN');
    }
    if(total!==offset||JSON.stringify({...before,observedAt:0})!==JSON.stringify({...after,observedAt:0}))
      fail('ONREZA_DELIVERY_UNKNOWN');
    return after;
  }
  function deploymentRead(id){
    if(!uuid(id))fail('ONREZA_DEPLOYMENT_REF_REQUIRED');
    const v=call('get','/v1/deployments/'+id,undefined,'read').value;
    if(v?.id!==id||v.projectId!==p.projectId||v.environmentId!==p.environmentId||
       v.serviceId!==p.serviceId||!sha(v.commitSha)||v.isPreview!==false||
       typeof v.status!=='string')fail('ONREZA_DEPLOYMENT_MISMATCH');
    return {deploymentId:id,commitSha:v.commitSha,status:v.status,active:v.isActive===true};
  }
  function exactDeployment(id,commit){
    if(!sha(commit))fail('ONREZA_DEPLOYMENT_REF_REQUIRED');
    const d=deploymentRead(id);
    if(d.commitSha!==commit)fail('ONREZA_DEPLOYMENT_MISMATCH');
    return d;
  }
  function servingCommit(s){
    if(!s.converged||!uuid(s.deploymentId))fail('ONREZA_CURRENT_RELEASE_UNKNOWN');
    const d=deploymentRead(s.deploymentId);
    if(d.status!=='LIVE')fail('ONREZA_CURRENT_RELEASE_UNKNOWN');
    return d.commitSha;
  }
  function retained(){
    // Activate only the configured compatible retained release, not arbitrary history.
    // Environment-level activation is disallowed unless the project has exactly one service.
    if(!uuid(p.recoveryReleaseId)||!uuid(p.recoveryDeploymentId)||
       !['SHA256','BLAKE3'].includes(p.recoveryDigestAlgorithm)||
       !/^[0-9a-f]{64}$/.test(p.recoveryDigest||'')||!sha(p.recoveryCommitSha))fail('ONREZA_RECOVERY_NOT_CONFIGURED');
    const v=call('get',envPath+'/releases',undefined,'read').value;
    const matches=Array.isArray(v?.releases)?v.releases.filter(r=>r.releaseId===p.recoveryReleaseId):[];
    if(matches.length!==1||matches[0].deploymentId!==p.recoveryDeploymentId||
       matches[0].contentDigest?.algorithm!==p.recoveryDigestAlgorithm||
       matches[0].contentDigest?.value!==p.recoveryDigest)fail('ONREZA_RETAINED_RELEASE_UNVERIFIED');
    exactDeployment(p.recoveryDeploymentId,p.recoveryCommitSha);
    return p.recoveryReleaseId;
  }
  function preview(action,requestId,approvedUpdate=null){
    if(!uuid7(requestId)||!actions.includes(action))fail('ONREZA_ACTION_DENIED');
    const restore=action==='recovery.activate-release',update=action==='release.update';
    if(update&&(!fixedRelease||approvedUpdate?.operationId!==requestId||!sha(approvedUpdate.commitSha)))
      fail('ONREZA_UPDATE_ADMISSION_REQUIRED');
    checkService(restore);
    const s=serving(),releaseId=restore?retained():null;
    const commitSha=restore?p.recoveryCommitSha:update?approvedUpdate.commitSha:
      fixedRelease?servingCommit(s):p.approvedCommitSha;
    if(update&&(s.generation!==approvedUpdate.previous.generation||
       s.deploymentId!==approvedUpdate.previous.deploymentId||servingCommit(s)!==approvedUpdate.previous.commitSha||
       commitSha===approvedUpdate.previous.commitSha))fail('ONREZA_UPDATE_PREDECESSOR_CHANGED');
    const idle=assertDeliveryIdle({commitSha:update?commitSha:null,environmentWide:restore,expectedGeneration:s.generation,operationId:requestId,previousDeploymentId:approvedUpdate?.previous?.deploymentId??null});
    if(restore&&idle.converged&&idle.observedReleaseId===releaseId)fail('ONREZA_DELIVERY_ALREADY_LIVE');
    return Object.freeze({action,requestId,projectId:p.projectId,environmentId:p.environmentId,
      serviceId:p.serviceId,expectedGeneration:s.generation,commitSha,releaseId});
  }
  function dispatch(intent,grant){
    // The existing durable claim must already be committed. admitEffect is a real
    // current OWNER recheck under the shared effect fence, not a local role boolean.
    if(!intent||!uuid7(intent.requestId)||!gen(intent.expectedGeneration)||
       intent.projectId!==p.projectId||intent.environmentId!==p.environmentId||
       intent.serviceId!==p.serviceId||!actions.includes(intent.action))fail('ONREZA_INTENT_DENIED');
    const keys=['action','requestId','projectId','environmentId','serviceId','expectedGeneration','commitSha','releaseId'];
    if(Object.keys(intent).length!==keys.length||keys.some(k=>!Object.prototype.hasOwnProperty.call(intent,k)))fail('ONREZA_INTENT_DENIED');
    const restore=intent.action==='recovery.activate-release',update=intent.action==='release.update';
    if(restore?(intent.releaseId!==p.recoveryReleaseId||intent.commitSha!==p.recoveryCommitSha):
       (intent.releaseId!==null||!sha(intent.commitSha)||update&&!fixedRelease||
         !update&&!fixedRelease&&intent.commitSha!==p.approvedCommitSha))fail('ONREZA_INTENT_DENIED');
    checkService(restore);
    const s=serving();
    if(s.generation!==intent.expectedGeneration)fail('ONREZA_GENERATION_CHANGED');
    if(!restore&&fixedRelease){
      const live=servingCommit(s);
      if(update?live===intent.commitSha:live!==intent.commitSha)fail('ONREZA_CURRENT_RELEASE_CHANGED');
    }
    if(restore&&retained()!==intent.releaseId)fail('ONREZA_RETAINED_RELEASE_UNVERIFIED');
    const credential=readCredential('write');
    if(admitEffect(intent,grant)!==true)fail('ONREZA_OWNER_CONFIRMATION_REQUIRED');
    // Recheck after the current authority/claim/approval checks, immediately
    // before POST. The existing provider expectedGeneration remains mandatory.
    // A delayed external webhook still requires qualified coordination;
    // a list snapshot by itself is not evidence that such a race is impossible.
    const idle=assertDeliveryIdle({commitSha:update?intent.commitSha:null,environmentWide:restore,
      expectedGeneration:intent.expectedGeneration,operationId:intent.requestId});
    if(restore&&idle.converged&&idle.observedReleaseId===intent.releaseId)fail('ONREZA_DELIVERY_ALREADY_LIVE');
    // Exactly one native POST. No retry after any ambiguous result.
    let r;
    if(restore){
      r=call('post',envPath+'/actions/activate-release',
        {releaseId:intent.releaseId,expectedGeneration:intent.expectedGeneration},'write',credential);
      const v=r.value;
      if(r.status!==202||!uuid(v?.operationId)||v.releaseId!==intent.releaseId||
         !greater(v.desiredGeneration,intent.expectedGeneration)||typeof v.status!=='string')fail('ONREZA_EFFECT_UNKNOWN');
      return {kind:'ACCEPTED',operationId:v.operationId,generation:v.desiredGeneration,
        deploymentId:p.recoveryDeploymentId,releaseId:v.releaseId,commitSha:intent.commitSha};
    }
    r=call('post','/v1/deployments/set',{projectId:p.projectId,environmentId:p.environmentId,
      expectedGeneration:intent.expectedGeneration,idempotencyKey:intent.requestId,
      selection:{kind:'SERVICES',services:[{serviceId:p.serviceId,branch:p.branch,commitSha:intent.commitSha}]}},'write',credential);
    const v=r.value;
    if(r.status!==200||!uuid(v?.operationId)||!greater(v.generation,intent.expectedGeneration)||
       !['PENDING','ACCEPTED'].includes(v.status)||typeof v.replayed!=='boolean'||
       !Array.isArray(v.deployments)||v.deployments.length!==1||v.deployments[0].serviceId!==p.serviceId||
       !uuid(v.deployments[0].id))fail('ONREZA_EFFECT_UNKNOWN');
    return {kind:'ACCEPTED',operationId:v.operationId,generation:v.generation,
      deploymentId:v.deployments[0].id,releaseId:null,commitSha:intent.commitSha};
  }
  function observe(receipt,intent=null){
    // The receipt is from the persisted dispatch result, not the mobile request.
    if(!receipt||receipt.kind!=='ACCEPTED'||!uuid(receipt.operationId)||!gen(receipt.generation)||
       !uuid(receipt.deploymentId)||!sha(receipt.commitSha)||
       !(receipt.releaseId===null||uuid(receipt.releaseId)))fail('ONREZA_RECEIPT_REQUIRED');
    // For a fixed release channel, status is bound to the immutable persisted
    // job intent, not a later promotion or mutable approvedCommitSha.
    const update=intent?.action==='release.update';
    if(receipt.releaseId===null?(fixedRelease?
       (!intent||!['release.update','recovery.redeploy'].includes(intent.action)||
        intent.projectId!==p.projectId||intent.environmentId!==p.environmentId||intent.serviceId!==p.serviceId||
        intent.releaseId!==null||receipt.commitSha!==intent.commitSha||!greater(receipt.generation,intent.expectedGeneration)):
       receipt.commitSha!==p.approvedCommitSha):
       (receipt.releaseId!==p.recoveryReleaseId||receipt.deploymentId!==p.recoveryDeploymentId||receipt.commitSha!==p.recoveryCommitSha))fail('ONREZA_RECEIPT_MISMATCH');
    const s=serving(),d=exactDeployment(receipt.deploymentId,receipt.commitSha);
    const exact=s.operationId===receipt.operationId&&s.generation===receipt.generation&&
       s.deploymentId===receipt.deploymentId&&(receipt.releaseId===null||s.observedReleaseId===receipt.releaseId);
    return {observedAt:s.observedAt,operationId:receipt.operationId,deploymentId:d.deploymentId,
      providerStatus:d.status,generation:s.generation,
      // A terminal failed update can be observed after rollback; settlement
      // still requires the separate exact rollback proof in DEPLOY admission.
      state:update&&['FAILED','CANCELLED'].includes(d.status)?'PROVIDER_FAILED':
        !exact?'UNKNOWN':s.converged&&d.status==='LIVE'?'SERVING_CONFIRMED':
        ['FAILED','CANCELLED'].includes(d.status)?'PROVIDER_FAILED':'IN_PROGRESS',
      applicationReadiness:'NOT_ATTESTED'};
  }
  // Trusted protected delivery/reconciliation readback only. No write permit.
  function inspectRetainedRelease(previous){
    if(!uuid(previous?.releaseId)||!uuid(previous.deploymentId)||!sha(previous.commitSha))fail('ONREZA_RECOVERY_NOT_CONFIGURED');
    checkService(true);
    const v=call('get',envPath+'/releases',undefined,'read').value;
    const matches=Array.isArray(v?.releases)?v.releases.filter(r=>r.releaseId===previous.releaseId):[];
    const d=matches[0]?.contentDigest;
    if(matches.length!==1||matches[0].deploymentId!==previous.deploymentId||!['SHA256','BLAKE3'].includes(d?.algorithm)||
      !/^[a-f0-9]{64}$/.test(d?.value??''))fail('ONREZA_RETAINED_RELEASE_UNVERIFIED');
    exactDeployment(previous.deploymentId,previous.commitSha);
    return {releaseId:previous.releaseId,deploymentId:previous.deploymentId,commitSha:previous.commitSha,contentDigest:d};
  }
  function inspectDelivery(deploymentId,commitSha){
    checkService(false);
    const s=serving(),d=exactDeployment(deploymentId,commitSha);
    return {serving:s,deployment:d};
  }
  return {serving,preview,dispatch,observe,inspectDelivery,inspectRetainedRelease,assertDeliveryIdle};
}
