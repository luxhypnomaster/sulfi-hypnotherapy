// Minimal GAS7 composition, no deployment, scheduled mutation or legacy admission.
// All bindings are trusted server-only values. No binding may come from request JSON.
import {createGas7AuthorityStore} from './drive-authority.mjs';
import {createPassiveGasRuntime} from './passive-gas-runtime.mjs';
import {createPassiveObserver} from './passive-observer.mjs';
import {createCf1Contract} from './cf1-contract.mjs';
import {createCf1Diagnostics} from './cf1-diagnostics.mjs';
import {createMvpManualRuntime} from './mvp-manual-runtime.mjs';
const documentId='1CoUcj9w8ckWN7CvphAKUH0Zi-PTUhk7G7zoyQuH0jN4';
const parentId='0ABrLaZRM6rT6Uk9PVA';
const fail=code=>{throw Error(code);};
const unavailable=()=>({ok:false,status:503,error:{code:'GAS7_BINDING_REQUIRED'}});
export function createMvpGasRuntime({Drive,UrlFetchApp,ScriptApp,storePort,profile,
  normalizeAuthority,admitBootstrap,admitMutation,verifyMaster,
  readProviderCredential,admitProviderRead,readVerifiedBackupStatus,manualBindings,clock=()=>Date.now()}){
  if(profile?.mode!=='MVP_MANUAL'||profile.authority?.documentId!==documentId||
    profile.authority?.parentId!==parentId||typeof verifyMaster!=='function'||
    typeof readProviderCredential!=='function'||typeof admitProviderRead!=='function'||
    typeof clock!=='function')fail('GAS7_BINDING_REQUIRED');
  const authority=createGas7AuthorityStore({Drive,UrlFetchApp,ScriptApp,storePort,
    profile:profile.authority,normalizeAuthority,admitBootstrap,admitMutation});
  // The actual verifier must check current record, identity, device, proof and deny.
  // It runs inside the existing lock, and MUST NOT reenter that lock.
  const verifyCurrentMaster=(credential,ctx)=>authority.withCurrent(current=>
    verifyMaster({credential,context:ctx,current})===true);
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
    try{if(!verifyCurrentMaster(request.credential,{targetRef:profile.targetRef,mode:'PASSIVE',now:clock()}))
      return {ok:false,status:403,error:{code:'OBSERVER_ACCESS_DENIED'}};}catch(_){return unavailable();}
    return {...after,result:{...after.result,backup}};
  }
  // No effect path is constructed unless all real private binding ports exist.
  let manual=null;
  if(manualBindings!==undefined&&manualBindings!==null)manual=createMvpManualRuntime({
    authority,storePort,UrlFetchApp,profile,clock,
    readManualCredential:manualBindings.readManualCredential,
    authorizeOwner:manualBindings.authorizeOwner,claimCommonEffect:manualBindings.claimCommonEffect,
    assertCommonEffect:manualBindings.assertCommonEffect,finalizeCommonEffect:manualBindings.finalizeCommonEffect});
  function dispatch(request){
    if(request?.operation==='gas7.status')return status(request);
    if(!manual)return unavailable();
    const denied=()=>({ok:false,status:403,error:{code:'GAS7_OPERATION_DENIED'}});
    const exact=(v,k)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.prototype.hasOwnProperty.call(v,x));
    if(request?.version!==1||typeof request.credential!=='string'||request.credential.length<1||
      request.credential.length>8192||Object.keys(request).some(k=>!['version','operation','credential','parameters','traceId'].includes(k))||
      ('traceId' in request&&!/^[a-f0-9]{32}$/.test(request.traceId||''))||
      !request.parameters||request.parameters.targetRef!==profile.targetRef)return denied();
    const q=request.parameters,proof={credential:request.credential,stepUp:null};
    try{
      let result;
      if(request.operation==='gas7.recoveryPreview'&&exact(q,['targetRef','action','requestId']))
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
    }catch(e){return ['MANUAL_OWNER_REQUIRED','MANUAL_OWNER_CHANGED','MANUAL_ACTION_DENIED','MANUAL_TARGET_DENIED','NATIVE_INTENT_INVALID','MANUAL_JOB_NOT_FOUND'].includes(e?.message)?denied():{ok:false,status:503,error:{code:'MANUAL_UNAVAILABLE'}};}
  }
  return Object.freeze({status,dispatch,
    initializeManualQueue:proof=>{if(!manual)fail('MANUAL_BINDING_REQUIRED');return manual.initializeQueue(proof);},
    // INTERNAL ONLY: bootstrap and mutation each check the actual proof and CAS in authority.
    // No HTTP mapping until the exact R1 proof contract is bound.
    initializeAuthority:(record,proof)=>authority.initialize(record,proof),
    replaceAuthority:(expectedDigest,record,proof)=>authority.replace(expectedDigest,record,proof),
    withCurrentAuthority:fn=>authority.withCurrent(fn)});
}
