// Minimal GAS7 composition, no deployment, scheduled mutation or legacy admission.
// All bindings are trusted server-only values. No binding may come from request JSON.
import {createGas7AuthorityStore} from './drive-authority.mjs';
import {createPassiveGasRuntime} from './passive-gas-runtime.mjs';
import {createPassiveObserver} from './passive-observer.mjs';
import {createCf1Contract} from './cf1-contract.mjs';
import {createCf1Diagnostics} from './cf1-diagnostics.mjs';
const documentId='1CoUcj9w8ckWN7CvphAKUH0Zi-PTUhk7G7zoyQuH0jN4';
const parentId='0ABrLaZRM6rT6Uk9PVA';
const fail=code=>{throw Error(code);};
const unavailable=()=>({ok:false,status:503,error:{code:'GAS7_BINDING_REQUIRED'}});
export function createMvpGasRuntime({Drive,UrlFetchApp,ScriptApp,storePort,profile,
  normalizeAuthority,admitBootstrap,admitMutation,verifyMaster,
  readProviderCredential,admitProviderRead,readVerifiedBackupStatus,clock=()=>Date.now()}){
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
  return Object.freeze({status,
    // INTERNAL ONLY: bootstrap and mutation each check the actual proof and CAS in authority.
    // No HTTP mapping until the exact R1 proof contract is bound.
    initializeAuthority:(record,proof)=>authority.initialize(record,proof),
    replaceAuthority:(expectedDigest,record,proof)=>authority.replace(expectedDigest,record,proof),
    withCurrentAuthority:fn=>authority.withCurrent(fn)});
}
