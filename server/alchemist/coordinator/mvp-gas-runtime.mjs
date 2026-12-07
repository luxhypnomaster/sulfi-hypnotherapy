// Minimal GAS7 composition, no deployment, scheduled mutation or legacy admission.
// All bindings are trusted server-only values. No binding may come from request JSON.
import {createGas7AuthorityStore} from './drive-authority.mjs';
import {createPassiveGasRuntime} from './passive-gas-runtime.mjs';
import {createPassiveObserver} from './passive-observer.mjs';
import {createCf1Contract} from './cf1-contract.mjs';
import {createCf1Diagnostics} from './cf1-diagnostics.mjs';
import {createMvpManualRuntime} from './mvp-manual-runtime.mjs';
import {createR1AuthorityCodec} from './r1-authority-codec.mjs';
const documentId='1CoUcj9w8ckWN7CvphAKUH0Zi-PTUhk7G7zoyQuH0jN4';
const parentId='0ABrLaZRM6rT6Uk9PVA';
const fail=code=>{throw Error(code);};
const unavailable=()=>({ok:false,status:503,error:{code:'GAS7_BINDING_REQUIRED'}});
export function createMvpGasRuntime({Drive,UrlFetchApp,ScriptApp,storePort,profile,
  admitBootstrap,admitEnrollmentMutation,verifyMaster,verifyAuthorityActor,admitAuthorityMutationFence,
  readProviderCredential,admitProviderRead,readVerifiedBackupStatus,manualBindings,clock=()=>Date.now()}){
  if(profile?.mode!=='MVP_MANUAL'||profile.authority?.documentId!==documentId||
    profile.authority?.parentId!==parentId||typeof verifyMaster!=='function'||
    typeof readProviderCredential!=='function'||typeof admitProviderRead!=='function'||
    typeof clock!=='function')fail('GAS7_BINDING_REQUIRED');
  const codec=createR1AuthorityCodec({ownerSubject:profile.authority.ownerSubject});
  const canonical=x=>JSON.stringify(x);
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
    // Other positive account/device admission requires actual verified R1
    // enrollment and exact owner/scoped-admin approval. No generic fallback.
    return proof?.kind==='R1_VERIFIED_ENROLLMENT'&&typeof admitEnrollmentMutation==='function'&&
      typeof admitAuthorityMutationFence==='function'&&admitEnrollmentMutation(old,next,proof)===true&&
      admitAuthorityMutationFence({current:{record:old,digest:storePort.sha256(canonical(old))},next,operationId:next.operationId})===true;
  }
  const authority=createGas7AuthorityStore({Drive,UrlFetchApp,ScriptApp,storePort,
    profile:profile.authority,normalizeAuthority:codec.normalizeAuthority,admitBootstrap,admitMutation});
  // Actual verifier must establish identity/device/proof (never a role boolean).
  // Role, scope and generations are rederived from the current external record.
  function readActor(credential,ctx,current){return checkedActor(current,verifyMaster({credential,context:ctx,current}));}
  const verifyCurrentMaster=(credential,ctx)=>authority.withCurrent(current=>{
    try{readActor(credential,ctx,current);return true;}catch(e){if(e?.message==='AUTHORITY_ACTOR_DENIED')return false;throw e;}
  });
  function mutateAuthority(q,credential){
    if(typeof verifyAuthorityActor!=='function'||typeof admitAuthorityMutationFence!=='function')fail('AUTHORITY_MUTATION_BINDING_REQUIRED');
    if(typeof q.requestId!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(q.requestId)||
      typeof q.expectedDigest!=='string'||!/^[a-f0-9]{64}$/.test(q.expectedDigest)||
      !['ROLE_SET','TRUST_SET'].includes(q.operation)||(q.operation==='ROLE_SET'&&q.request?.requestId!==q.requestId))fail('AUTHORITY_ACTION_INVALID');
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
    if(!p.plan.changed)return {...p.plan.result,sequence:p.record.sequence,digest:p.digest};
    const committed=authority.replace(p.digest,p.record,proof);
    return {...p.plan.result,...committed};
  }
  const contract=createCf1Contract(storePort.sha256);
  const passive=createPassiveGasRuntime({targetRef:profile.targetRef,
    environmentId:profile.environmentId,clock,UrlFetchApp,storePort,
    readCredential:readProviderCredential,admitProvider:admitProviderRead,verifyCurrentMaster,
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
  if(manualBindings!==undefined&&manualBindings!==null&&typeof manualBindings.authorizeOwner!=='function')fail('MANUAL_BINDING_REQUIRED');
  if(manualBindings!==undefined&&manualBindings!==null)manual=createMvpManualRuntime({
    authority,storePort,UrlFetchApp,profile,clock,
    readManualCredential:manualBindings.readManualCredential,
    authorizeOwner:x=>checkedActor(x.current,manualBindings.authorizeOwner(x)),claimCommonEffect:manualBindings.claimCommonEffect,
    assertCommonEffect:manualBindings.assertCommonEffect,finalizeCommonEffect:manualBindings.finalizeCommonEffect});
  function dispatch(request){
    if(request?.operation==='gas7.status')return status(request);
    const denied=()=>({ok:false,status:403,error:{code:'GAS7_OPERATION_DENIED'}});
    const exact=(v,k)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.prototype.hasOwnProperty.call(v,x));
    if(request?.version!==1||typeof request.credential!=='string'||request.credential.length<1||
      request.credential.length>8192||Object.keys(request).some(k=>!['version','operation','credential','parameters','traceId'].includes(k))||
      ('traceId' in request&&(typeof request.traceId!=='string'||!/^[a-f0-9]{32}$/.test(request.traceId)))||
      !request.parameters||request.parameters.targetRef!==profile.targetRef)return denied();
    const q=request.parameters,proof={credential:request.credential,stepUp:null};
    try{
      let result;
      if(request.operation==='gas7.authorityMutate'&&exact(q,['targetRef','operation','requestId','expectedDigest','request','proof'])&&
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
