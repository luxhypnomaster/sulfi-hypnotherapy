// GAS7-MVP native manual control; uses the existing durable coordinator queue.
// Trusted ports perform the real independent R1 proof and shared effect interlock.
// No scheduler, automatic dispatch, blind retry, new queue or DB restore.
import {createCoordinatorCore} from './core.mjs';
import {createSnapshotStore} from './storage.mjs';
import {createOnrezaManualControl} from './onreza-manual.mjs';
const fail=code=>{throw Error(code);};
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(x);
const exact=(v,k)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.prototype.hasOwnProperty.call(v,x));
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const uuid7=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(x);
const intentKeys=['action','requestId','projectId','environmentId','serviceId','expectedGeneration','commitSha','releaseId'];
export function createMvpManualRuntime({authority,storePort,UrlFetchApp,profile,
  readManualCredential,authorizeOwner,claimCommonEffect,assertCommonEffect,finalizeCommonEffect,readLostReceipt,prepareUpdate,clock=()=>Date.now()}){
  const p=profile;
  if(![p?.serverId,p?.environment,p?.targetRef].every(id)||!p.provider||
    p.provider.environmentId!==p.environmentId||
    [authority?.withCurrent,readManualCredential,authorizeOwner,claimCommonEffect,assertCommonEffect,finalizeCommonEffect,clock].some(f=>typeof f!=='function'))fail('MANUAL_BINDING_REQUIRED');
  const core=createCoordinatorCore(),store=createSnapshotStore(storePort,{clock});
  let active=null;
  function actor(current,phase,action,proof){
    const a=authorizeOwner({current,phase,action,proof,targetRef:p.targetRef,now:clock()});
    // Trusted verifier output, not raw JSON. It must check OWNER, current
    // grant/device/nonce/PoP and consume the exact confirmation only at EFFECT.
    if(a?.verified!==true||a.role!=='OWNER'||!id(a.principalRef)||
      !Number.isSafeInteger(a.expiresAt)||a.expiresAt<=clock())fail('MANUAL_OWNER_REQUIRED');
    return a;
  }
  function sameOwner(a,b){if(a.principalRef!==b.principalRef)fail('MANUAL_OWNER_CHANGED');}
  const native=createOnrezaManualControl({UrlFetchApp,profile:p.provider,readCredential:readManualCredential,clock,
    admitEffect(intent,grant){
      if(grant!==active||!grant||!equal(intent,grant.job.request.nativeIntent))return false;
      if(assertCommonEffect({claim:grant.claim,current:grant.current,job:grant.job,intent})!==true)return false;
      // Final proof consumption occurs after provider prechecks, under the same current authority lock.
      const a=actor(grant.current,'CONFIRM_EFFECT',intent,grant.proof);
      sameOwner(a,grant.owner);
      return true;
    }});
  function normalize(intent){
    if(!exact(intent,intentKeys)||intent.projectId!==p.provider.projectId||
      intent.environmentId!==p.provider.environmentId||intent.serviceId!==p.provider.serviceId)fail('MANUAL_TARGET_DENIED');
    const fixed=p.provider.branch==='release/protocol22'&&
      ['release/protocol22','refs/heads/release/protocol22'].includes(p.provider.sourceRef);
    if(intent.action==='release.update'?(!fixed||intent.releaseId!==null||typeof prepareUpdate!=='function'):
      intent.action==='recovery.redeploy'?(!fixed&&intent.commitSha!==p.provider.approvedCommitSha||intent.releaseId!==null):
      (intent.action!=='recovery.activate-release'||intent.commitSha!==p.provider.recoveryCommitSha||intent.releaseId!==p.provider.recoveryReleaseId))fail('MANUAL_TARGET_DENIED');
    const r=core.normalizeRequest({version:1,requestId:intent.requestId,serverId:p.serverId,environment:p.environment,
      operation:intent.action,targetRef:p.targetRef,releaseSha:intent.commitSha,incidentId:'manual',nativeIntent:intent});
    return core.normalizeRequest({...r,incidentId:'manual-'+storePort.sha256(JSON.stringify(r.nativeIntent))});
  }
  const key=requestId=>p.serverId+':'+p.environment+':'+requestId;
  const find=(s,requestId)=>s.jobs.find(j=>j.id===key(requestId));
  function project(j,observation=null){
    return {requestId:j.request.requestId,action:j.request.operation,targetRef:p.targetRef,
      state:j.status==='CLAIMED'?'UNKNOWN':j.status,providerReceipt:j.providerReceipt,
      observation,applicationReadiness:j.request.operation==='release.update'&&j.status==='PASS'?'STARTUP_CONFIRMED':'NOT_ATTESTED'};
  }
  function uncertain(job){
    // Durable CLAIMED already forbids repeat POST if the following write fails.
    try{
      const s=store.read(),j=find(s,job.request.requestId);
      if(!j||j.fence!==job.fence)fail('MANUAL_CLAIM_LOST');
      if(j.status==='CLAIMED')return project(store.apply({type:'UNKNOWN',jobId:j.id,fence:j.fence},{internalVerified:true},s.revision));
      return project(j);
    }catch(_){return {requestId:job.request.requestId,action:job.request.operation,targetRef:p.targetRef,state:'UNKNOWN',providerReceipt:null,observation:null,applicationReadiness:'NOT_ATTESTED'};}
  }
  function preview(action,requestId,proof){
    // The OWNER may discover the single approved update through the existing
    // preview route without knowing a protected operation ID in advance.
    // null is legal ONLY for release.update and binds the preview proof.
    if(!(uuid7(requestId)||action==='release.update'&&requestId===null)||
      !['recovery.redeploy','recovery.activate-release','release.update'].includes(action))fail('MANUAL_ACTION_DENIED');
    return authority.withCurrent(current=>{
      const owner=actor(current,'PREVIEW',{action,requestId},proof);
      const pin=action==='release.update'?(typeof prepareUpdate==='function'?
        prepareUpdate({current,owner,requestId,phase:'PREVIEW'}):fail('UPDATE_BINDING_REQUIRED')):null;
      return native.preview(action,pin?pin.operationId:requestId,pin);
    });
  }
  function confirm(intent,proof){
    const r=normalize(intent);
    const prepared=authority.withCurrent(current=>({owner:actor(current,'CONFIRM_PREPARE',r.nativeIntent,proof),revision:current.record.sequence,digest:current.digest}));
    let s=store.read(),j=find(s,r.requestId);
    if(j){
      if(!equal(j.request,r)||j.principalRef!==prepared.owner.principalRef)fail('IDEMPOTENCY_CONFLICT');
      return project(j); // readback only, no second send on duplicate confirmation
    }
    // Avoid creating a durable send intent/claim when the provider is
    // already processing an automatic deployment. Existing jobs are readback-only.
    const live=native.preview(r.nativeIntent.action,r.nativeIntent.requestId,
      r.operation==='release.update'?authority.withCurrent(current=>{
        if(current.digest!==prepared.digest)fail('MANUAL_AUTHORITY_CHANGED');
        return prepareUpdate({current,owner:prepared.owner,requestId:r.requestId,intent:r.nativeIntent,phase:'CLAIM'});
      }):null);
    if(!equal(live,r.nativeIntent))fail('MANUAL_PROVIDER_STATE_CHANGED');
    if(r.operation==='release.update')authority.withCurrent(current=>{
      if(current.digest!==prepared.digest)fail('MANUAL_AUTHORITY_CHANGED');
      prepareUpdate({current,owner:prepared.owner,requestId:r.requestId,intent:r.nativeIntent,phase:'CLAIM'});
    });
    const a={verified:true,mode:'MANUAL',role:'OWNER',principalRef:prepared.owner.principalRef,
      policyRevision:prepared.revision,expiresAt:prepared.owner.expiresAt,serverId:r.serverId,
      environment:r.environment,requestId:r.requestId,operation:r.operation,targetRef:r.targetRef,
      incidentId:r.incidentId,releaseSha:r.releaseSha,backupId:r.backupId,recoveryAdmitted:true,nativeIntent:r.nativeIntent};
    j=store.apply({type:'ENQUEUE',request:r},{authority:a},s.revision);
    const grant={verified:true,jobId:j.id,policyRevision:a.policyRevision,expiresAt:a.expiresAt};
    s=store.read();
    const claimed=store.apply({type:'CLAIM',jobId:j.id},{internalVerified:true,executionGrant:grant},s.revision);
    if(grant.expiresAt<=clock())return project(claimed);
    s=store.read();
    j=store.apply({type:'BEGIN_SEND',jobId:j.id,fence:claimed.fence},{internalVerified:true,executionGrant:grant},s.revision);
    // No provider mutation until durable BEGIN_SEND. Only a specifically
    // proven busy rejection before the common claim/POST may be cancelled.
    let enteredProvider=false;
    try{
      const receipt=authority.withCurrent(current=>{
        if(current.digest!==prepared.digest||current.record.sequence!==prepared.revision)fail('MANUAL_AUTHORITY_CHANGED');
        const owner=actor(current,'CONFIRM_PREPARE',r.nativeIntent,proof);sameOwner(owner,prepared.owner);
        const claim=claimCommonEffect({current,job:j,intent:r.nativeIntent});
        if(claim?.verified!==true||claim.jobId!==j.id||claim.fence!==j.fence||
          claim.targetRef!==p.targetRef||claim.currentDigest!==current.digest)fail('MANUAL_COMMON_FENCE_REQUIRED');
        // Claim is durable and remains held across UNKNOWN; no release in finally.
        active={current,job:j,claim,owner,proof};
        try{enteredProvider=true;return native.dispatch(r.nativeIntent,active);}finally{active=null;}
      });
      s=store.read();
      const saved=store.apply({type:'DISPATCHED',jobId:j.id,fence:j.fence,runRef:receipt.operationId,providerReceipt:receipt},
        {internalVerified:true},s.revision);
      return project(saved);
    }catch(e){
      if(!enteredProvider&&e?.message==='MANUAL_COMMON_BUSY_UNSENT'){
        try{
          s=store.read();const live=find(s,j.request.requestId);
          if(!live||live.fence!==j.fence||live.status!=='CLAIMED')return uncertain(j);
          return project(store.apply({type:'ABORT_UNSENT_NATIVE',jobId:j.id,fence:j.fence},
            {internalVerified:true,verifiedNoSend:{verified:true,jobId:j.id,fence:j.fence,reason:'COMMON_EFFECT_BUSY_BEFORE_SEND'}},s.revision));
        }catch(_){}
      }
      return uncertain(j);
    }
  }
  function status(requestId,proof){
    if(!uuid7(requestId))fail('MANUAL_ACTION_DENIED');
    let s=store.read(),j=find(s,requestId);
    if(!j||!j.request.nativeIntent)fail('MANUAL_JOB_NOT_FOUND');
    const checked=authority.withCurrent(current=>{
      const a=actor(current,'STATUS',{requestId},proof);
      if(a.principalRef!==j.principalRef)fail('MANUAL_OWNER_CHANGED');
      if(['PASS','FAIL','CANCELLED'].includes(j.status))return {observation:null};
      if(!j.providerReceipt){
        if(!['CLAIMED','UNKNOWN'].includes(j.status)||typeof readLostReceipt!=='function')return {observation:null};
        let proof,observation;
        try{
          // Only actual protected executor correlation; never use mobile JSON,
          // commit equality alone or an inferred provider operation ID.
          proof=readLostReceipt({current,job:j});
          if(!proof||proof.verified!==true||proof.jobId!==j.id||proof.fence!==j.fence)return {observation:null};
          const receipt=core.normalizeNativeReceipt(proof.providerReceipt,j.request);
          observation=native.observe(receipt,j.request.nativeIntent);
          if(observation.state==='UNKNOWN')return {observation:null};
          return {observation,recovered:{...proof,providerReceipt:receipt}};
        }catch(_){return {observation:null};}
      }
      let observation;try{observation=native.observe(j.providerReceipt,j.request.nativeIntent);}catch(_){return {observation:null};}
      if(!['SERVING_CONFIRMED','PROVIDER_FAILED'].includes(observation.state))return {observation};
      const status=observation.state==='SERVING_CONFIRMED'?'PASS':'FAIL';
      const receipt={receiptId:'manual-'+storePort.sha256(JSON.stringify([j.id,j.fence,j.runRef,status])),jobId:j.id,
        fence:j.fence,operation:j.request.operation,serverId:j.request.serverId,environment:j.request.environment,
        status,runRef:j.runRef,final:true};
      // Real common fence release only on correlated final observation, with idempotent readback.
      // No release from timeout or provider acceptance alone.
      let verified;try{verified=finalizeCommonEffect({current,job:j,observation,receipt});}catch(_){return {observation};}
      if(verified?.verified!==true||verified.safeToRelease!==true||verified.receiptId!==receipt.receiptId||
        verified.jobId!==j.id||verified.fence!==j.fence||verified.status!==status||verified.runRef!==j.runRef)return {observation};
      return {observation,receipt,verified};
    });
    if(checked.recovered){
      try{
        s=store.read();
        j=store.apply({type:'RECONCILE_NATIVE',jobId:j.id,fence:j.fence,providerReceipt:checked.recovered.providerReceipt},
          {internalVerified:true,verifiedNativeReceipt:checked.recovered},s.revision);
      }catch(_){return project(j);}
      // Exact receipt is now durable. The ordinary next status observation
      // can settle the existing claim; no second provider mutation.
      return project(j,checked.observation);
    }
    if(checked.receipt){
      try{
        s=store.read();
        j=store.apply({type:'RESOLVE',jobId:j.id,fence:j.fence,receipt:checked.receipt},
          {internalVerified:true,verifiedReceipt:checked.verified},s.revision);
      }catch(_){return project(j,checked.observation);}
    }
    return project(j,checked.observation);
  }
  function initializeQueue(proof){
    authority.withCurrent(current=>actor(current,'QUEUE_INITIALIZE',{targetRef:p.targetRef},proof));
    // Explicit private provisioning, no genesis from ordinary requests.
    return store.initialize();
  }
  return Object.freeze({preview,confirm,status,initializeQueue});
}
