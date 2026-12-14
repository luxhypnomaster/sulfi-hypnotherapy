// Minimal GAS7 composition, no deployment, scheduled mutation or legacy admission.
// All bindings are trusted server-only values. No binding may come from request JSON.
import {createGas7AuthorityStore} from './drive-authority.mjs';
import {createPassiveGasRuntime} from './passive-gas-runtime.mjs';
import {createPassiveObserver} from './passive-observer.mjs';
import {createCf1Contract} from './cf1-contract.mjs';
import {createCf1Diagnostics} from './cf1-diagnostics.mjs';
import {createMvpManualRuntime} from './mvp-manual-runtime.mjs';
import {createR1AuthorityCodec} from './r1-authority-codec.mjs';
import {createGas7EffectState} from './gas7-effect-protocol.mjs';
import {createGas7MasterProof,createGas7ProofPrimitives} from './gas7-master-proof.mjs';
import {createGas7EnrollmentOffers} from './gas7-enrollment-offers.mjs';
import {createOnrezaManualControl} from './onreza-manual.mjs';
import {createGatewayControl} from './deploy-gateway-control.mjs';
const documentId='1CoUcj9w8ckWN7CvphAKUH0Zi-PTUhk7G7zoyQuH0jN4';
const parentId='0ABrLaZRM6rT6Uk9PVA';
const fail=code=>{throw Error(code);};
const unavailable=()=>({ok:false,status:503,error:{code:'GAS7_BINDING_REQUIRED'}});
export function createMvpGasRuntime({Drive,UrlFetchApp,ScriptApp,storePort,profile,
  admitBootstrap,proofPrimitives,verifyGoogle,verifyMachineIdentity,
  readProviderCredential,admitProviderRead,readVerifiedBackupStatus,authorizeDeploy,authorizeGatewayOwner,validateGatewayAdmission,authorizeNativeUpdate,readDeploySettlement,readLostManualReceipt,manualBindings,sourceSha,
  nativePreparation,exactPreparation,commitNativePreparation,readNativePreparationReceipt,assertReleaseWritesAllowed,retireNativePreparation,startupBackup,admitStartupClaim,
  assertGreenfieldInstalled,markGreenfieldDelivery,readGreenfieldActivation,clock=()=>Date.now()}){
  const ownerOnly=profile?.mode==='MVP_OWNER_ONLY';
  if(!ownerOnly&&profile?.mode!=='MVP_MANUAL'||profile.authority?.documentId!==documentId||
    profile.authority?.parentId!==parentId||typeof verifyMachineIdentity!=='function'||
    typeof admitBootstrap!=='function'||!ownerOnly&&(typeof readProviderCredential!=='function'||typeof admitProviderRead!=='function')||
    typeof clock!=='function')fail('GAS7_BINDING_REQUIRED');
  const codec=createR1AuthorityCodec({ownerSubject:profile.authority.ownerSubject});
  const canonical=x=>JSON.stringify(x);
  const effect=createGas7EffectState({storePort,scope:profile.authority.scope,epoch:profile.authority.epoch,targetRef:profile.targetRef});
  function admitGenesis(record,proof){
    if(admitBootstrap(record,proof)!==true)return false;
    // Same virgin fence and authority lock for both commissioning modes.
    if(storePort.get('gas7.iam.effect.v1')===null)effect.initialize();
    else{const s=effect.read();if(s.active!==null||s.last!==null||s.startup!==null||s.startupLast!==null)
      fail('COMMON_EFFECT_BOOTSTRAP_NOT_VIRGIN');}
    return true;
  }
  if(ownerOnly){
    // No device proof, enrollment, observer, provider, queue or recovery
    // runtime is constructed before the separately sealed full profile.
    const authority=createGas7AuthorityStore({Drive,UrlFetchApp,ScriptApp,storePort,
      profile:profile.authority,normalizeAuthority:codec.normalizeAuthority,
      admitBootstrap:admitGenesis,admitMutation:()=>false});
    const denied=()=>({ok:false,status:403,error:{code:'GAS7_OPERATION_DENIED'}});
    const exact=(v,k)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.prototype.hasOwnProperty.call(v,x));
    function dispatch(request){
      if(request?.version!==1||request.operation!=='gas7.bootstrap'||
        typeof request.credential!=='string'||request.credential.length<1||request.credential.length>32768||
        Object.keys(request).some(k=>!['version','operation','credential','parameters','traceId'].includes(k))||
        ('traceId' in request&&(typeof request.traceId!=='string'||!/^[a-f0-9]{32}$/.test(request.traceId)))||
        !exact(request.parameters,['targetRef','record'])||request.parameters.targetRef!==profile.targetRef)return denied();
      try{return {ok:true,status:200,result:authority.initialize(request.parameters.record,{credential:request.credential})};}
      catch(e){return e?.message==='AUTHORITY_ALREADY_INITIALIZED'?
        {ok:false,status:409,error:{code:'GAS7_STATE_CONFLICT'}}:unavailable();}
    }
    return Object.freeze({status:denied,dispatch});
  }
  const proofPort=createGas7MasterProof({storePort,environment:profile.r1Environment,audience:profile.r1Audience,
    googleAudience:profile.googleAudience,primitives:proofPrimitives,verifyGoogle,clock});
  const action=(operation,request)=>({operation,request});
  const offers=createGas7EnrollmentOffers({storePort,codec,primitives:proofPrimitives,hash:proofPort.actionHash,clock});
  const verifyMaster=({credential,current})=>proofPort.verify({current,credential,
    action:action('gas7.status',{targetRef:profile.targetRef}),consume:true});
  const verifyAuthorityActor=({phase,current,action:a,credential,stepUp,requestId,expectedDigest})=>
    proofPort.verify({current,credential,stepUp,consume:phase==='COMMIT',action:action('gas7.authorityMutate',{
      targetRef:profile.targetRef,operation:a.operation,requestId,expectedDigest,request:a.request})});
  const admitAuthorityMutationFence=()=>{assertReleaseWritesAllowed?.();return effect.assertIdle();};
  function authorizeManual({current,phase,action:a,proof}){
    const op=phase==='PREVIEW'?'gas7.recoveryPreview':phase==='STATUS'?'gas7.recoveryStatus':'gas7.recoveryConfirm';
    const request=phase==='PREVIEW'?{targetRef:profile.targetRef,action:a.action,requestId:a.requestId}:
      phase==='STATUS'?{targetRef:profile.targetRef,requestId:a.requestId}:{targetRef:profile.targetRef,intent:a};
    if(phase==='QUEUE_INITIALIZE')return proofPort.verify({current,credential:proof.credential,stepUp:proof.stepUp,
      action:action('gas7.queueInitialize',{targetRef:profile.targetRef}),consume:true});
    return proofPort.verify({current,credential:proof.credential,stepUp:proof.stepUp,
      action:action(op,request),consume:phase!=='CONFIRM_PREPARE'});
  }
  const updateIntent=intent=>intent.action==='release.update';
  const jobKind=job=>updateIntent(job.request.nativeIntent)?'DEPLOY':'MANUAL';
  const jobBinding=job=>jobKind(job)==='DEPLOY'?'deploy:'+job.request.nativeIntent.commitSha:'manual:'+job.id+':'+job.fence;
  // All callers are inside the current authority lock after an independent
  // OWNER proof, or use the exact durable job/claim with another current proof.
  function prepareUpdate({current,owner,requestId,intent,phase}){
    if(typeof authorizeNativeUpdate!=='function')fail('UPDATE_BINDING_REQUIRED');
    const pin=authorizeNativeUpdate({current,owner,requestId,intent,phase});
    if(phase!=='SETTLEMENT'){
      const old=deliveryInspector.inspectDelivery(pin.previous.deploymentId,pin.previous.commitSha);
      if(!confirmServing(old,pin.previous))fail('DEPLOY_PREVIOUS_RELEASE_CHANGED');
    }
    return pin;
  }
  function claimCommonEffect({current,job,intent}){
    const kind=jobKind(job),binding=jobBinding(job);
    if(kind!=='DEPLOY'){
      assertReleaseWritesAllowed?.();
      // Restoring a retained release uses existing qualified archive evidence
      // without waking the failed P22 or initiating a new capture.
      if(intent.action==='recovery.activate-release'&&readVerifiedBackupStatus?.({targetRef:profile.targetRef,now:clock()})?.state!=='PASS')
        fail('DEPLOY_BACKUP_REQUIRED');
    }
    if(kind==='DEPLOY')prepareUpdate({current,owner:{role:'OWNER',principalRef:job.principalRef},
      requestId:intent.requestId,intent,phase:'CLAIM'});
    let claim;
    try{claim=effect.claim(current,{operationId:intent.requestId,kind,principal:job.principalRef,binding});}
    catch(e){
      // COMMON_EFFECT_BUSY is emitted before any property write. Confirm a
      // different active claim and no exact completed claim before classifying
      // this local job as provably unsent.
      if(e?.message==='COMMON_EFFECT_BUSY'){
        const s=effect.read();
        if(s.active&&s.active.operationId!==intent.requestId&&s.last?.claim.operationId!==intent.requestId&&
          s.startup?.claim.operationId!==intent.requestId&&s.startupLast?.claim.operationId!==intent.requestId)
          fail('MANUAL_COMMON_BUSY_UNSENT');
      }
      throw e;
    }
    return {verified:true,jobId:job.id,fence:job.fence,targetRef:profile.targetRef,currentDigest:current.digest,claim};
  }
  function assertCommonEffect({claim,current,job,intent}){
    if(claim?.jobId!==job.id||claim.fence!==job.fence||claim.claim?.operationId!==intent.requestId||
      claim.claim.kind!==jobKind(job)||claim.claim.binding!==jobBinding(job)||
      claim.claim.principal!==job.principalRef||!effect.assertClaim(current,claim.claim))return false;
    // Refresh the protected admission and backup/readback immediately before
    // the one native POST. Preview alone never authorizes delivery.
    if(jobKind(job)==='DEPLOY')prepareUpdate({current,owner:{role:'OWNER',principalRef:job.principalRef},
      requestId:intent.requestId,intent,phase:'CLAIM'});
    return true;
  }
  function finalizeCommonEffect({current,job,observation,receipt}){
    const state=effect.read(),claim=state.active?.operationId===job.request.requestId?state.active:state.last?.claim;
    const kind=jobKind(job);
    if(!claim||claim.kind!==kind||claim.operationId!==job.request.requestId||claim.principal!==job.principalRef||
      claim.binding!==jobBinding(job)||receipt.jobId!==job.id||receipt.fence!==job.fence||
      receipt.runRef!==job.runRef||receipt.final!==true||
      (observation.state==='SERVING_CONFIRMED'?'PASS':observation.state==='PROVIDER_FAILED'?'FAIL':null)!==receipt.status)fail('MANUAL_COMMON_FENCE_REQUIRED');
    const terminal={claim,outcome:receipt.status,receiptId:receipt.receiptId};
    if(kind==='DEPLOY'&&canonical(state.last)!==canonical(terminal)){
      effect.assertClaim(current,claim);
      const provider=job.providerReceipt;
      if(!provider||provider.operationId!==job.runRef||observation.operationId!==provider.operationId||
         observation.deploymentId!==provider.deploymentId)fail('DEPLOY_READBACK_UNCONFIRMED');
      if(receipt.status==='PASS'){
        // native.observe has verified the exact operation, generation,
        // deployment, commit and current provider convergence. DEPLOY finish
        // additionally requires the same parent's SETTLED startup child.
        if(observation.generation!==provider.generation||
          state.startup!==null||state.startupLast?.parentOperationId!==claim.operationId||
          state.startupLast.outcome!=='SETTLED')fail('COMMON_EFFECT_STARTUP_UNSETTLED');
      }else{
        // Provider failure is NOT safe release. Require actual protected
        // rollback evidence and independent exact prior serving readback.
        if(typeof readDeploySettlement!=='function')fail('DEPLOY_SETTLEMENT_REQUIRED');
        const pin=prepareUpdate({current,owner:{role:'OWNER',principalRef:job.principalRef},
          requestId:job.request.requestId,intent:job.request.nativeIntent,phase:'SETTLEMENT'});
        const proof=readDeploySettlement(pin,{outcome:'FAIL',receiptId:receipt.receiptId}),d=proof.delivery;
        if(d.operationId!==provider.operationId||d.deploymentId!==provider.deploymentId||
           d.generation!==provider.generation||d.commitSha!==provider.commitSha||
           !greater(proof.rollback.generation,d.generation)||
           !confirmServing(deliveryInspector.inspectDelivery(proof.rollback.deploymentId,proof.rollback.commitSha),proof.rollback))
          fail('DEPLOY_ROLLBACK_UNCONFIRMED');
      }
    }
    effect.finish(current,claim,{outcome:receipt.status,receiptId:receipt.receiptId});
    if(kind==='DEPLOY')retireNativePreparation?.(claim.operationId);
    return {verified:true,safeToRelease:true,receiptId:receipt.receiptId,jobId:job.id,fence:job.fence,status:receipt.status,runRef:job.runRef};
  }
  function checkedActor(current,verified){return codec.resolveMaster(current.record.authority,verified,clock());}
  // Final mutation admission happens inside the existing authority lock, after
  // CAS predecessor check. Exact R1 proof and cross-server interlock are real bindings.
  function admitMutation(old,next,proof){
    if(proof?.kind==='R1_ADMIN_ACTION'){
      if(typeof verifyAuthorityActor!=='function'||typeof admitAuthorityMutationFence!=='function')return false;
      const current={record:old,digest:storePort.sha256(canonical(old))};
      if(proof.expectedDigest!==current.digest||proof.requestId!==next.operationId)return false;
      const a=checkedActor(current,verifyAuthorityActor({phase:'COMMIT',current,action:proof.action,
        credential:proof.credential,stepUp:proof.stepUp,requestId:proof.requestId,expectedDigest:proof.expectedDigest}));
      const plan=codec.plan(old.authority,a,proof.action.operation,proof.action.request);
      return plan.changed&&canonical(plan.authority)===canonical(next.authority)&&
        admitAuthorityMutationFence({current,next,action:proof.action,actor:a,operationId:proof.requestId})===true;
    }
    // Other positive device admission is bound to the exact verified workload
    // claim or the existing owner/scoped-admin proof. No generic fallback.
    if(['FIRST_OWNER_DEVICE','AUTO_BASE_DEVICE'].includes(proof?.kind)){
      const current={record:old,digest:storePort.sha256(canonical(old))},c=proof.claim;
      if(verifyMachineIdentity(proof.credential,profile.effectMachineSubject,profile.effectMachineAudience)!==profile.effectMachineSubject||
        c?.kind!=='P22'||c.principal!==profile.effectMachineSubject||c.binding!=='request:/_iam/r1/enroll/complete'||
        c.floor?.digest!==current.digest||next.operationId!==c.operationId||proof.outcome!=='DENIED'||proof.receiptId!==c.operationId)return false;
      assertReleaseWritesAllowed?.();effect.assertClaim(current,c);
      const plan=proof.kind==='FIRST_OWNER_DEVICE'?offers.firstOwnerPlan(current,c):offers.autoBasePlan(current,c);
      if(!plan?.changed||canonical(plan.authority)!==canonical(next.authority))return false;
      // SQL rollback is acknowledged by the verified workload. The
      // common claim stays active until the new Docs head and floor are
      // durably read back in the same lock (afterMutation below).
      return true;
    }
    if(proof?.kind!=='R1_VERIFIED_ENROLLMENT')return false;
    const current={record:old,digest:storePort.sha256(canonical(old))};
    if(current.digest!==proof.request.expectedDigest||next.operationId!==proof.request.requestId)return false;
    assertReleaseWritesAllowed?.();effect.assertIdle();
    const a=checkedActor(current,proofPort.verify({current,credential:proof.credential,stepUp:proof.stepUp,
      action:action('gas7.enrollmentAdmit',proof.request),consume:true}));
    const plan=offers.plan(current,a,proof.request);
    return plan.changed&&canonical(plan.authority)===canonical(next.authority);
  }
  const authority=createGas7AuthorityStore({Drive,UrlFetchApp,ScriptApp,storePort,
    profile:profile.authority,normalizeAuthority:codec.normalizeAuthority,admitBootstrap:admitGenesis,admitMutation,afterMutation:(old,next,proof,receipt)=>{
      if(!['FIRST_OWNER_DEVICE','AUTO_BASE_DEVICE'].includes(proof?.kind))return;
      if(receipt.operationId!==proof.claim.operationId||receipt.digest!==next.digest||
        next.record.previous!==old.digest)fail('AUTHORITY_ENROLLMENT_WRITE_UNKNOWN');
      // Deliberately settle against the exact predecessor floor of this
      // one claim, not a fresh permit from the newly published authority.
      effect.finish(old,proof.claim,{outcome:proof.outcome,receiptId:proof.receiptId});
    }});
  // Actual verifier must establish identity/device/proof (never a role boolean).
  // Role, scope and generations are rederived from the current external record.
  function readActor(credential,ctx,current){return checkedActor(current,verifyMaster({credential,context:ctx,current}));}
  const verifyCurrentMaster=(credential,ctx)=>authority.withCurrent(current=>{
    try{readActor(credential,ctx,current);return true;}catch(e){if(e?.message==='AUTHORITY_ACTOR_DENIED')return false;throw e;}
  });
  // Narrow, action-bound read of the same authoritative role record. No
  // account listing, SQL authority, or new writer. Self lookup supports the
  // existing MASTER role editor; target read is limited to its edit scope.
  function readAuthorityRole(q,credential){
    if(q.accountId!==null&&(typeof q.accountId!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(q.accountId)))fail('AUTHORITY_ACTION_INVALID');
    return authority.withCurrent(current=>{
      const actor=checkedActor(current,proofPort.verify({current,credential,
        action:action('gas7.authorityRole',{targetRef:profile.targetRef,accountId:q.accountId}),consume:true}));
      const payload=current.record.authority,a=payload.accounts.find(x=>x.uid===actor.uid);
      const t=payload.accounts.find(x=>x.uid===(q.accountId??actor.uid));
      if(!t||!a||t.uid!==a.uid&&a.role!=='OWNER'&&
        (!a.canManageSubordinateRoles||t.role==='OWNER'||t.canManageSubordinateRoles))fail('AUTHORITY_TARGET_DENIED');
      const project=x=>({accountId:x.uid,role:x.role,roleVersion:x.roleVersion,canManageSubordinateRoles:x.canManageSubordinateRoles});
      const staffLinks=payload.links.filter(l=>l.uid===t.uid&&l.product==='MASTER').slice(0,20).map(l=>{
        const d=payload.installations.find(x=>x.iid===l.iid);
        return {iid:l.iid,status:l.status,trustRevision:l.trustRevision,admissionScope:l.admissionScope==='STAFF'?'STAFF':'BASE',blocked:!d||d.blocked||t.blocked};
       });
       return {targetRef:profile.targetRef,actor:project(a),account:project(t),staffLinks,
        head:{sequence:current.record.sequence,digest:current.digest,operationId:current.record.operationId,previous:current.record.previous}};
    });
  }
  function mutateAuthority(q,credential){
    if(typeof verifyAuthorityActor!=='function'||typeof admitAuthorityMutationFence!=='function')fail('AUTHORITY_MUTATION_BINDING_REQUIRED');
    if(typeof q.requestId!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(q.requestId)||
      typeof q.expectedDigest!=='string'||!/^[a-f0-9]{64}$/.test(q.expectedDigest)||
      !['ROLE_SET','TRUST_SET','STAFF_ADMIT'].includes(q.operation)||(q.operation==='ROLE_SET'&&q.request?.requestId!==q.requestId))fail('AUTHORITY_ACTION_INVALID');
    const action={operation:q.operation,request:q.request};
    const proof={kind:'R1_ADMIN_ACTION',action,requestId:q.requestId,expectedDigest:q.expectedDigest,credential,stepUp:q.proof};
    const p=authority.withCurrent(current=>{
      if(current.digest!==q.expectedDigest)fail('AUTHORITY_VERSION_CONFLICT');
      const a=checkedActor(current,verifyAuthorityActor({phase:'PLAN',current,action,credential,stepUp:q.proof,
        requestId:q.requestId,expectedDigest:q.expectedDigest}));
      const plan=codec.plan(current.record.authority,a,q.operation,q.request);
      if(!plan.changed)return {plan,record:current.record,digest:current.digest};
      if(!Number.isSafeInteger(current.record.sequence+1))fail('AUTHORITY_REVISION_LIMIT');
      return {plan,digest:current.digest,record:{version:1,state:'ACTIVE',scope:current.record.scope,epoch:current.record.epoch,
        sequence:current.record.sequence+1,previous:current.digest,operationId:q.requestId,authority:plan.authority}};
    });
    if(!p.plan.changed){
      authority.withCurrent(current=>{if(current.digest!==p.digest)fail('AUTHORITY_VERSION_CONFLICT');
        effect.assertIdle();verifyAuthorityActor({phase:'COMMIT',current,action,credential,stepUp:q.proof,requestId:q.requestId,expectedDigest:q.expectedDigest});});
      return {...p.plan.result,sequence:p.record.sequence,digest:p.digest};
    }
    const committed=authority.replace(p.digest,p.record,proof);
    return {...p.plan.result,...committed};
  }
  function finishEnrollment(q,credential){
    const c=q.claim;
    if(c.binding!=='request:/_iam/r1/enroll/complete'||q.outcome!=='DENIED'||q.receiptId!==c.operationId)
      return authority.withCurrent(current=>effect.finish(current,c,{outcome:q.outcome,receiptId:q.receiptId}));
    const p=authority.withCurrent(current=>{
      const s=effect.read();
      if(canonical(s.last)===canonical({claim:c,outcome:q.outcome,receiptId:q.receiptId}))return null;
      effect.assertClaim(current,c);
      const first=offers.firstOwnerPlan(current,c);
      const plan=first??offers.autoBasePlan(current,c);
      if(!plan?.changed)return null;
      const kind=first?'FIRST_OWNER_DEVICE':'AUTO_BASE_DEVICE';
      if(!Number.isSafeInteger(current.record.sequence+1))fail('AUTHORITY_REVISION_LIMIT');
      return {plan,kind,digest:current.digest,record:{version:1,state:'ACTIVE',scope:current.record.scope,epoch:current.record.epoch,
       sequence:current.record.sequence+1,previous:current.digest,operationId:c.operationId,authority:plan.authority}};
    });
    if(!p)return authority.withCurrent(current=>effect.finish(current,c,{outcome:q.outcome,receiptId:q.receiptId}));
    authority.replace(p.digest,p.record,{kind:p.kind,claim:c,outcome:q.outcome,receiptId:q.receiptId,credential});
    try{authority.withCurrent(()=>offers.remove(p.plan));}catch(_){}
    return {claim:c,outcome:q.outcome,receiptId:q.receiptId};
  }
  function admitEnrollment(q,credential){
    const request={targetRef:q.targetRef,offerId:q.offerId,offerDigest:q.offerDigest,expectedDigest:q.expectedDigest,requestId:q.requestId};
    if(typeof q.requestId!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(q.requestId)||
      typeof q.offerId!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(q.offerId)||
      !/^[a-f0-9]{64}$/.test(q.offerDigest??'')||!/^[a-f0-9]{64}$/.test(q.expectedDigest??''))fail('AUTHORITY_ACTION_INVALID');
    const p=authority.withCurrent(current=>{
      if(current.digest!==q.expectedDigest)fail('AUTHORITY_VERSION_CONFLICT');
      assertReleaseWritesAllowed?.();effect.assertIdle();
      const a=checkedActor(current,proofPort.verify({current,credential,stepUp:q.proof,
       action:action('gas7.enrollmentAdmit',request)}));
      const plan=offers.plan(current,a,request);
      if(!plan.changed){
       proofPort.verify({current,credential,stepUp:q.proof,action:action('gas7.enrollmentAdmit',request),consume:true});
       return {plan,record:current.record,digest:current.digest};
      }
      if(!Number.isSafeInteger(current.record.sequence+1))fail('AUTHORITY_REVISION_LIMIT');
      return {plan,digest:current.digest,record:{version:1,state:'ACTIVE',scope:current.record.scope,epoch:current.record.epoch,
       sequence:current.record.sequence+1,previous:current.digest,operationId:q.requestId,authority:plan.authority}};
    });
    const receipt=p.plan.changed?authority.replace(p.digest,p.record,{kind:'R1_VERIFIED_ENROLLMENT',request,credential,stepUp:q.proof}):
      {sequence:p.record.sequence,digest:p.digest,operationId:q.requestId};
    try{authority.withCurrent(()=>offers.remove(request));}catch(_){}
    return {...receipt,state:'ADMITTED',uid:p.plan.uid,iid:p.plan.iid};
  }
  const contract=createCf1Contract(storePort.sha256);
  const passive=createPassiveGasRuntime({targetRef:profile.targetRef,
    environmentId:profile.environmentId,clock,UrlFetchApp,storePort,
    readCredential:readProviderCredential,admitProvider:admitProviderRead,verifyCurrentMaster,allowDeployPermissions:true,
    observerFactory:createPassiveObserver,diagnosticClassifier:createCf1Diagnostics(contract).classify});
  function status(request){
    const before=passive.status(request);
    if(before.ok!==true)return before;
    // Existing passive observer enforces a 60-second minimum interval and no wake.
    // Read-only status refresh, not an exposed tick/dispatch or scheduler.
    try{passive.scheduledTick();}catch(_){}
    const after=passive.status(request);
    if(after.ok!==true)return after;
    let backup={state:'UNKNOWN'};
    // Never return arbitrary receipt contents or report a backup from a missing proof.
    if(typeof readVerifiedBackupStatus==='function'){
      try{
        const now=clock(),v=readVerifiedBackupStatus({targetRef:profile.targetRef,now});
        if(v?.targetRef===profile.targetRef&&v.verified===true&&
          ['PASS','FAIL','IN_PROGRESS'].includes(v.state)&&
          Number.isSafeInteger(v.observedAt)&&v.observedAt>=0&&v.observedAt<=now&&
          Number.isSafeInteger(v.validUntil)&&v.validUntil>now)
          backup={state:v.state,observedAt:v.observedAt,validUntil:v.validUntil};
      }catch(_){}
    }
    let authorityHead;
    try{authorityHead=authority.withCurrent(current=>{
      readActor(request.credential,{targetRef:profile.targetRef,mode:'PASSIVE',now:clock()},current);
      return {sequence:current.record.sequence,digest:current.digest};
    });}catch(e){return e?.message==='AUTHORITY_ACTOR_DENIED'?{ok:false,status:403,error:{code:'OBSERVER_ACCESS_DENIED'}}:unavailable();}
    return {...after,result:{...after.result,backup,authorityHead}};
  }
  // No effect path is constructed unless all real private binding ports exist.
  let manual=null;
  if(manualBindings!==undefined&&manualBindings!==null&&typeof manualBindings.readManualCredential!=='function')fail('MANUAL_BINDING_REQUIRED');
  if(manualBindings!==undefined&&manualBindings!==null)manual=createMvpManualRuntime({
    authority,storePort,UrlFetchApp,profile,clock,
    readManualCredential:manualBindings.readManualCredential,
    authorizeOwner:x=>checkedActor(x.current,authorizeManual(x)),claimCommonEffect,
    assertCommonEffect,finalizeCommonEffect,prepareUpdate,
    readLostReceipt:({current,job})=>{
      if(typeof readLostManualReceipt!=='function')return null;
      const claim=effect.read().active;
      if(!claim||claim.kind!==jobKind(job)||claim.operationId!==job.request.requestId||claim.principal!==job.principalRef||
        claim.binding!==jobBinding(job))return null;
      effect.assertClaim(current,claim);
      return readLostManualReceipt({claim,job});
    }});
  // Reuse the native provider's exact read-only target/source verification.
  // This inspector cannot dispatch an ONREZA mutation.
  const deliveryInspector=createOnrezaManualControl({UrlFetchApp,profile:profile.provider,
    readCredential:kind=>kind==='read'?readProviderCredential()?.token??null:null,admitEffect:()=>false,clock});
  const greater=(x,y)=>typeof x==='string'&&typeof y==='string'&&(x.length>y.length||x.length===y.length&&x>y);
  function confirmServing(actual,want){
    const s=actual.serving,d=actual.deployment;
    return s.converged===true&&s.deploymentId===want.deploymentId&&s.observedReleaseId===want.releaseId&&
      s.desiredReleaseId===want.releaseId&&s.generation===want.generation&&d.status==='LIVE'&&
      d.commitSha===want.commitSha&&(!want.operationId||s.operationId===want.operationId);
  }
  const gateway=typeof authorizeGatewayOwner==='function'&&typeof validateGatewayAdmission==='function'?createGatewayControl({
    storePort,profile,sourceSha,authorizeOwner:authorizeGatewayOwner,validateAdmission:validateGatewayAdmission,
    validatePrevious,inspectDelivery:(id,commit)=>{
      if(id!==null)return deliveryInspector.inspectDelivery(id,commit);
      const s=deliveryInspector.serving();if(!s.converged||!s.deploymentId)return {serving:s,deployment:null};
      // Exact target/source checks remain in existing inspector. Read current
      // candidate via the pinned admission, not a caller-selected provider target.
      const raw=storePort.get('gas7.mvp.deployAdmission.v1');if(raw===null)return {serving:s,deployment:null};
      const p=JSON.parse(raw);
      if(s.deploymentId===p.previous.deploymentId)return {serving:s,deployment:null};
      return deliveryInspector.inspectDelivery(s.deploymentId,p.commitSha);
    },confirmServing,effect,retireAdmission:retireNativePreparation,clock}):null;
  const preparationPath='request:/_iam/r1/p22/admin/release-prepare';
  function validatePrevious(pin){
    const old=deliveryInspector.inspectDelivery(pin.previous.deploymentId,pin.previous.commitSha);
    if(!confirmServing(old,pin.previous))fail('DEPLOY_PREVIOUS_RELEASE_CHANGED');
    deliveryInspector.inspectRetainedRelease(pin.previous);
    deliveryInspector.assertDeliveryIdle({commitSha:pin.commitSha,expectedGeneration:pin.previous.generation,operationId:pin.operationId,startupOperationId:pin.startupOperationId??null,previousDeploymentId:pin.previous.deploymentId});
  }
  function preparationStatus(q,credential){
    return authority.withCurrent(current=>{
      const actor=checkedActor(current,proofPort.verify({current,credential,consume:true,
        action:action('gas7.releasePreparationStatus',{targetRef:profile.targetRef})}));
      if(actor.role!=='OWNER')fail('MANUAL_OWNER_REQUIRED');
      const v=nativePreparation(current),s=effect.read();
      if(s.active)return {...exactPreparation(v.pin),state:'IN_PROGRESS'};
      validatePrevious(v.pin);
      return {...exactPreparation(v.pin),state:v.state};
    });
  }
  function machinePreparation(q,credential,operation){
    const principal=verifyMachineIdentity(credential,profile.effectMachineSubject,profile.effectMachineAudience);
    if(principal!==profile.effectMachineSubject||q.claim?.principal!==principal||q.claim?.kind!=='P22')fail('AUTHORITY_ACTOR_DENIED');
    return authority.withCurrent(current=>{
      effect.assertClaim(current,q.claim);
      if(operation==='gas7.startupBackup'){
        if(q.claim.binding!=='startup')fail('AUTHORITY_ACTOR_DENIED');
        const s=effect.read(),parent=s.active?.operationId===q.claim.operationId?null:s.active;
        const proof=startupBackup(current,parent);
        if(proof?.mode==='GREENFIELD'&&proof.startupOperationId!==q.claim.operationId)fail('GREENFIELD_DEPLOY_ADMISSION_REQUIRED');
        return proof;
      }
      if(q.claim.binding!==preparationPath)fail('AUTHORITY_ACTOR_DENIED');
      if(operation==='gas7.releasePreparationReadback')return readNativePreparationReceipt(current,q.claim,q.operationId,q.commitSha);
      const v=nativePreparation(current);
      if(v.state!=='NEEDS_ARCHIVE'||v.pin.operationId!==q.operationId||v.pin.commitSha!==q.commitSha)fail('UPDATE_PREPARATION_REQUIRED');
      validatePrevious(v.pin);
      if(operation==='gas7.releasePreparationDraft')return {...exactPreparation(v.pin),state:v.state};
      return commitNativePreparation({current,claim:q.claim,operationId:q.operationId,commitSha:q.commitSha,evidence:q.evidence});
    });
  }
  function deployClaim(q,credential){
    if(typeof authorizeDeploy!=='function')fail('DEPLOY_BINDING_REQUIRED');
    return authority.withCurrent(current=>{
      const pin=authorizeDeploy({credential,current,operationId:q.operationId,binding:q.binding,phase:'CLAIM'});
      effect.assertIdle();
      const old=deliveryInspector.inspectDelivery(pin.previous.deploymentId,pin.previous.commitSha);
      if(!confirmServing(old,pin.previous))fail('DEPLOY_PREVIOUS_RELEASE_CHANGED');
      // For the primary automatic route this claim is obtained BEFORE the
      // approved ref promotion that triggers the provider. No provider POST.
      deliveryInspector.assertDeliveryIdle({commitSha:pin.commitSha,expectedGeneration:pin.previous.generation,operationId:pin.operationId,startupOperationId:pin.startupOperationId??null,previousDeploymentId:pin.previous.deploymentId});
      return effect.claim(current,{operationId:pin.operationId,kind:'DEPLOY',principal:pin.principal,binding:q.binding});
    });
  }
  function deployFinish(q,credential){
    if(typeof authorizeDeploy!=='function'||typeof readDeploySettlement!=='function')fail('DEPLOY_BINDING_REQUIRED');
    return authority.withCurrent(current=>{
      const c=q.claim,pin=authorizeDeploy({credential,current,operationId:c.operationId,binding:c.binding,phase:'FINISH'});
      if(c.kind!=='DEPLOY'||c.principal!==pin.principal||c.floor?.digest!==pin.authorityDigest)fail('DEPLOY_IDENTITY_DENIED');
      // Exact already-persisted terminal receipt is a readback, not a new effect.
      const last=effect.read().last;
      if(last&&canonical(last)===canonical({claim:c,outcome:q.outcome,receiptId:q.receiptId})){
        if(pin.deliveryMode==='GREENFIELD_AUTO')gateway?.persistReceipt(last);
        if(['ONREZA_AUTO','GREENFIELD_AUTO'].includes(pin.deliveryMode))retireNativePreparation?.(c.operationId);
        return last;
      }
      effect.assertClaim(current,c);
      const proof=readDeploySettlement(pin,{outcome:q.outcome,receiptId:q.receiptId});
      const d=proof.delivery;
      if(!greater(d.generation,pin.previous.generation))fail('DEPLOY_GENERATION_MISMATCH');
      const observed=deliveryInspector.inspectDelivery(d.deploymentId,d.commitSha);
      if(q.outcome==='PASS'){
        if(!confirmServing(observed,d))fail('DEPLOY_READBACK_UNCONFIRMED');
      }else{
        // Fail closed until actual terminal candidate + exact prior release
        // rollback readback; no automatic recovery or release by timeout.
        if(!['FAILED','CANCELLED'].includes(observed.deployment.status)||
          !greater(proof.rollback.generation,d.generation)||
          !confirmServing(deliveryInspector.inspectDelivery(proof.rollback.deploymentId,proof.rollback.commitSha),proof.rollback))
          fail('DEPLOY_ROLLBACK_UNCONFIRMED');
      }
      if(pin.deliveryMode==='GREENFIELD_AUTO'){
        if(q.outcome!=='PASS'||effect.read().startupLast?.outcome!=='SETTLED'||
           effect.read().startupLast?.parentOperationId!==c.operationId||
           typeof markGreenfieldDelivery!=='function'||markGreenfieldDelivery(pin,effect.read().startupLast)!==true)fail('GREENFIELD_DEPLOY_HOLD');
      }
      const terminal=effect.finish(current,c,{outcome:q.outcome,receiptId:q.receiptId});
      if(pin.deliveryMode==='GREENFIELD_AUTO')gateway?.persistReceipt(terminal);
      if(['ONREZA_AUTO','GREENFIELD_AUTO'].includes(pin.deliveryMode))retireNativePreparation?.(c.operationId);
      return terminal;
    });
  }
  function activationProof(current,principal){
    if(typeof readGreenfieldActivation!=='function'||typeof assertReleaseWritesAllowed!=='function')fail('GREENFIELD_DELIVERY_REQUIRED');
    const m=readGreenfieldActivation(current),state=effect.read(),last=state.last;
    if(!m||gateway&&!gateway.activationAllowed(m.operationId)||state.active!==null||state.startup!==null||state.startupLast!==null||
      last?.outcome!=='PASS'||last.claim.kind!=='DEPLOY'||last.claim.operationId!==m.operationId||
      last.claim.binding!=='deploy:'+m.commitSha||last.claim.targetRef!==profile.targetRef||
      last.claim.floor.scope!==m.scope||last.claim.floor.epoch!==m.epoch||
      last.claim.floor.sequence!==1||last.claim.floor.digest!==m.authorityDigest)fail('GREENFIELD_DELIVERY_REQUIRED');
    assertReleaseWritesAllowed();
    return {state:'AUTHORIZED',...m,deployReceiptId:last.receiptId,principal};
  }
  function activationStatus(q,credential){
    const principal=verifyMachineIdentity(credential,profile.effectMachineSubject,profile.effectMachineAudience);
    if(principal!==profile.effectMachineSubject)fail('AUTHORITY_ACTOR_DENIED');
    return authority.withCurrent(current=>{
      const proof=activationProof(current,principal);
      for(const k of ['targetRef','commitSha','operationId','startupOperationId','database','installationAuthorizationRef','authorityDigest'])
        if(q[k]!==proof[k])fail('AUTHORITY_ACTION_INVALID');
      return proof;
    });
  }
  function effectStatus(q,credential){
    return authority.withCurrent(current=>{
      const s=effect.read(),records=[s.active,s.startup?.claim,s.last?.claim,s.startupLast?.claim];
      const c=records.find(x=>x?.operationId===q.operationId);
      if(!c)fail('COMMON_EFFECT_STATUS_UNKNOWN');
      if(c.kind==='P22'){
        const principal=verifyMachineIdentity(credential,profile.effectMachineSubject,profile.effectMachineAudience);
        if(principal!==profile.effectMachineSubject||c.principal!==principal)fail('AUTHORITY_ACTOR_DENIED');
      }else if(c.kind==='DEPLOY'){
        if(typeof authorizeDeploy!=='function')fail('DEPLOY_BINDING_REQUIRED');
        const pin=authorizeDeploy({credential,current,operationId:c.operationId,binding:c.binding,phase:'STATUS'});
        if(c.principal!==pin.principal)fail('DEPLOY_IDENTITY_DENIED');
      }else fail('AUTHORITY_ACTOR_DENIED');
      const last=s.last?.claim.operationId===c.operationId?s.last:
        s.startupLast?.claim.operationId===c.operationId?{claim:s.startupLast.claim,outcome:s.startupLast.outcome,receiptId:s.startupLast.receiptId}:null;
      return {claim:c,state:last?'SETTLED':'ACTIVE',receipt:last};
    });
  }
  function dispatch(request){
    if(request?.operation==='gas7.status')return status(request);
    const denied=()=>({ok:false,status:403,error:{code:'GAS7_OPERATION_DENIED'}});
    const exact=(v,k)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.prototype.hasOwnProperty.call(v,x));
    if(request?.version!==1||(request.operation!=='gas7.masterChallenge'&&(typeof request.credential!=='string'||request.credential.length<1||
      request.credential.length>32768))||Object.keys(request).some(k=>!['version','operation','credential','parameters','traceId'].includes(k))||
      ('traceId' in request&&(typeof request.traceId!=='string'||!/^[a-f0-9]{32}$/.test(request.traceId)))||
      !request.parameters||request.parameters.targetRef!==profile.targetRef)return denied();
    const q=request.parameters,proof={credential:request.credential,stepUp:null};
    try{
      let result;
      if(['gas7.gatewayOpen','gas7.gatewayStatus','gas7.gatewayCheckpoint','gas7.gatewayAdmission','gas7.gatewaySettlement','gas7.gatewayClose'].includes(request.operation)){
        if(!gateway)return unavailable();
        result=authority.withCurrent(current=>gateway.dispatch(request.operation,q,current,request.credential));
      }else if(request.operation==='gas7.bootstrap'&&exact(q,['targetRef','record']))
        result=authority.initialize(q.record,{credential:request.credential});
      else if(request.operation==='gas7.queueInitialize'&&exact(q,['targetRef'])){
        if(!manual)return unavailable();
        manual.initializeQueue(proof);result={state:'INITIALIZED'};
      }
      else if(request.operation==='gas7.masterChallenge'&&exact(q,['targetRef','uid','iid','actionHash']))
        result=authority.withCurrent(current=>proofPort.issue(current,q));
      else if(request.operation==='gas7.effectClaim'&&exact(q,['targetRef','operationId','binding'])){
        if(typeof q.binding==='string'&&/^deploy:[a-f0-9]{40}$/.test(q.binding))
          return {ok:true,status:200,result:deployClaim(q,request.credential)};
        const principal=verifyMachineIdentity(request.credential,profile.effectMachineSubject,profile.effectMachineAudience);
        if(principal!==profile.effectMachineSubject||typeof q.binding!=='string'||
          !/^(startup|normal-plane|control:greenfield|request:\/_iam\/r1\/enroll\/complete|request:\/_iam\/r1\/p22\/admin\/release-prepare|backup:(create|verify|restore-test|list))$/.test(q.binding))return denied();
        result=authority.withCurrent(current=>{
          if(q.binding==='startup')admitStartupClaim?.(current,effect.read().active,q.operationId);
          else assertReleaseWritesAllowed?.();
          if(['control:greenfield','normal-plane'].includes(q.binding)&&
             (typeof assertGreenfieldInstalled!=='function'||assertGreenfieldInstalled()!==true))fail('GREENFIELD_DELIVERY_REQUIRED');
          if(q.binding==='control:greenfield'){
            const approval=activationProof(current,principal);
            if(q.operationId!==approval.initializeOperationId)fail('AUTHORITY_ACTOR_DENIED');
            const a=current.record.authority;
            if(current.record.sequence!==1||a.accounts.length!==1||a.accounts[0].role!=='OWNER'||
               a.accounts[0].blocked||a.installations.length||a.links.length||a.securityRevision!=='0')
              fail('AUTHORITY_BOOTSTRAP_DENIED');
          }
          return effect.claim(current,{operationId:q.operationId,kind:'P22',principal,binding:q.binding});
        });
      }else if(request.operation==='gas7.effectFinish'&&exact(q,['targetRef','claim','outcome','receiptId'])){
        if(q.claim?.kind==='DEPLOY')return {ok:true,status:200,result:deployFinish(q,request.credential)};
        const principal=verifyMachineIdentity(request.credential,profile.effectMachineSubject,profile.effectMachineAudience);
        if(principal!==profile.effectMachineSubject||q.claim?.principal!==principal||q.claim?.kind!=='P22')return denied();
        result=finishEnrollment(q,request.credential);
      }else if(request.operation==='gas7.greenfieldActivation'&&exact(q,['targetRef','commitSha','operationId','startupOperationId','database','installationAuthorizationRef','authorityDigest']))
        result=activationStatus(q,request.credential);
      else if(request.operation==='gas7.effectStatus'&&exact(q,['targetRef','operationId']))
        result=effectStatus(q,request.credential);
      else if(request.operation==='gas7.releasePreparationStatus'&&exact(q,['targetRef']))
        result=preparationStatus(q,request.credential);
      else if((request.operation==='gas7.releasePreparationDraft'||request.operation==='gas7.releasePreparationReadback')&&
        exact(q,['targetRef','claim','operationId','commitSha'])||
        request.operation==='gas7.releasePreparationPublish'&&exact(q,['targetRef','claim','operationId','commitSha','evidence'])||
        request.operation==='gas7.startupBackup'&&exact(q,['targetRef','claim']))
        result=machinePreparation(q,request.credential,request.operation);
      else if(request.operation==='gas7.enrollmentOffer'&&exact(q,['targetRef','claim','offer'])){
        const principal=verifyMachineIdentity(request.credential,profile.effectMachineSubject,profile.effectMachineAudience);
        if(principal!==profile.effectMachineSubject||q.claim?.principal!==principal||
          q.claim?.kind!=='P22'||q.claim.binding!=='request:/_iam/r1/enroll/complete')return denied();
        result=authority.withCurrent(current=>{effect.assertClaim(current,q.claim);return offers.offer(current,q.offer,q.claim);});
      }else if(request.operation==='gas7.enrollmentList'&&exact(q,['targetRef'])){
        result=authority.withCurrent(current=>{
          const a=checkedActor(current,proofPort.verify({current,credential:request.credential,
            action:action('gas7.enrollmentList',{targetRef:profile.targetRef}),consume:true}));
          return {expectedDigest:current.digest,offers:offers.list(current,a)};
        });
      }else if(request.operation==='gas7.enrollmentAdmit'&&exact(q,['targetRef','offerId','offerDigest','expectedDigest','requestId','proof']))
        result=admitEnrollment(q,request.credential);
      else if(request.operation==='gas7.authorityRole'&&exact(q,['targetRef','accountId']))
        result=readAuthorityRole(q,request.credential);
      else if(request.operation==='gas7.authorityMutate'&&exact(q,['targetRef','operation','requestId','expectedDigest','request','proof'])&&
        exact(q.proof,['challengeId','idToken','signature'])&&typeof q.proof.challengeId==='string'&&/^[A-Za-z0-9_-]{43}$/.test(q.proof.challengeId)&&
        typeof q.proof.idToken==='string'&&q.proof.idToken.length<=16384&&typeof q.proof.signature==='string'&&q.proof.signature.length<=108)
        result=mutateAuthority(q,request.credential);
      else if(!manual)return unavailable();
      else if(request.operation==='gas7.recoveryPreview'&&exact(q,['targetRef','action','requestId']))
        result=manual.preview(q.action,q.requestId,proof);
      else if(request.operation==='gas7.recoveryConfirm'&&exact(q,['targetRef','intent','proof'])&&
        exact(q.proof,['challengeId','idToken','signature'])&&
        typeof q.proof.challengeId==='string'&&/^[A-Za-z0-9_-]{43}$/.test(q.proof.challengeId)&&
        typeof q.proof.idToken==='string'&&q.proof.idToken.length<=16384&&
        typeof q.proof.signature==='string'&&q.proof.signature.length<=108)
        result=manual.confirm(q.intent,{...proof,stepUp:q.proof});
      else if(request.operation==='gas7.recoveryStatus'&&exact(q,['targetRef','requestId']))
        result=manual.status(q.requestId,proof);
      else return denied();
      return {ok:true,status:200,result};
    }catch(e){
      if(e?.message==='COMMON_EFFECT_BUSY')return {ok:false,status:409,error:{code:'COMMON_EFFECT_BUSY'}};
      if(['gas7.gatewayOpen','gas7.gatewayStatus','gas7.gatewayCheckpoint','gas7.gatewayAdmission','gas7.gatewaySettlement','gas7.gatewayClose'].includes(request.operation)&&/^GATEWAY_[A-Z_]{1,80}$/.test(e?.message||''))return {ok:false,status:409,error:{code:e.message}};
      if(['AUTHORITY_VERSION_CONFLICT','AUTHORITY_CONFLICT','AUTHORITY_STATE_CONFLICT','IDEMPOTENCY_CONFLICT'].includes(e?.message))
        return {ok:false,status:409,error:{code:'GAS7_STATE_CONFLICT'}};
      return ['MANUAL_OWNER_REQUIRED','MANUAL_OWNER_CHANGED','MANUAL_ACTION_DENIED','MANUAL_TARGET_DENIED','NATIVE_INTENT_INVALID','MANUAL_JOB_NOT_FOUND',
        'AUTHORITY_ACTOR_DENIED','AUTHORITY_TARGET_DENIED','AUTHORITY_ACTION_INVALID','AUTHORITY_MUTATION_DENIED'].includes(e?.message)?
        denied():{ok:false,status:503,error:{code:'GAS7_OPERATION_UNAVAILABLE'}};
    }
  }
  return Object.freeze({status,dispatch,
    initializeManualQueue:proof=>{if(!manual)fail('MANUAL_BINDING_REQUIRED');return manual.initializeQueue(proof);},
    // INTERNAL ONLY: bootstrap and mutation each check the actual proof and CAS in authority.
    // No HTTP mapping until the exact R1 proof contract is bound.
    initializeAuthority:(record,proof)=>authority.initialize(record,proof),
    replaceAuthority:(expectedDigest,record,proof)=>authority.replace(expectedDigest,record,proof),
    withCurrentAuthority:fn=>authority.withCurrent(fn)});
}
