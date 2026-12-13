import {createHash} from 'node:crypto';

// Runs only inside the existing trusted deployment, after exact-plan
// system.initialize readback. The server still verifies the OWNER token,
// pinned record, private ACL, virgin floor and CAS. Never retry a mutation.
export async function finishGreenfieldGenesis({record,targetRef,observed,bootstrap,inspect}) {
 const valid=v=>v?.state==='INSPECTED'&&v.commissioningMode==='MVP_MANUAL'&&
  v.complete===true&&v.sourceConfigured===true&&v.profilePresent===true&&
  v.nonceMissing===false&&['UNINITIALIZED','ACTIVE'].includes(v.registryState);
 if(!valid(observed)||typeof bootstrap!=='function'||typeof inspect!=='function')
  throw Error('GAS7_GENESIS_INSPECTION_REQUIRED');
 // The authenticated inspect has checked the actual registry, floor and
 // the pinned OWNER. Existing ACTIVE is never rewritten or re-created.
 if(observed.registryState==='ACTIVE')return {observed,genesis:'ALREADY_ACTIVE'};
 if(observed.bootstrapPresent!==true||record?.state!=='ACTIVE'||record.sequence!==1||
  typeof targetRef!=='string'||!targetRef)throw Error('GAS7_GENESIS_PLAN_REQUIRED');
 const digest=createHash('sha256').update(JSON.stringify(record)).digest('hex');
 const result=await bootstrap({targetRef,record});
 if(result?.ok!==true||result.status!==200||result.result?.sequence!==1||
  result.result?.digest!==digest||result.result?.operationId!==record.operationId)
  throw Error('GAS7_GENESIS_RECEIPT_UNKNOWN');
 const after=await inspect();
 if(!valid(after)||after.sourceSha!==observed.sourceSha||after.registryState!=='ACTIVE'||
  after.providerReadPresent!==observed.providerReadPresent||after.providerWritePresent!==observed.providerWritePresent)
  throw Error('GAS7_GENESIS_READBACK_UNKNOWN');
 return {observed:after,genesis:'CREATED'};
}

// Commissioning is shared by the installation and immutable-version resume
// paths. The actual protected inspect verifies the exact plan seal, current
// registry owner/UID and floor. Only the server can qualify a virgin state.
// A missing acknowledgement never causes another apply or bootstrap here.
export async function commissionGas7({sourceSha,provisioning,initializeOwner,inspect,apply,bootstrap,qualify,newNonce}){
 const plan=provisioning?.plan,mode=plan?.profile?.mode;
 const fail=code=>{throw Error(code);};
 const flags=['sourceConfigured','complete','nonceMissing','profilePresent','bootstrapPresent','providerReadPresent','providerWritePresent'];
 function valid(v,state){
  return v?.state===state&&v.sourceSha===sourceSha&&v.commissioningMode===mode&&
   ['UNINITIALIZED','ACTIVE'].includes(v.registryState)&&flags.every(k=>typeof v[k]==='boolean');
 }
 function complete(v,state='INSPECTED'){
  return valid(v,state)&&v.complete===true&&v.sourceConfigured===true&&v.nonceMissing===false&&v.profilePresent===true&&
   (v.registryState==='ACTIVE'||v.bootstrapPresent===true)&&
   (plan.providerRead===null||v.providerReadPresent===true)&&
   (plan.providerWrite===null||v.providerWritePresent===true);
 }
 function sameFlags(a,b){
  return ['bootstrapPresent','providerReadPresent','providerWritePresent'].every(k=>a[k]===b[k]);
 }
 if(!['MVP_MANUAL','MVP_OWNER_ONLY'].includes(mode)||typeof inspect!=='function'||typeof apply!=='function'||
   typeof qualify!=='function'||typeof newNonce!=='function'||
   initializeOwner===true&&(mode!=='MVP_MANUAL'||typeof bootstrap!=='function'||!provisioning.record))
  fail('GAS7_COMMISSION_PLAN_REQUIRED');
 await qualify();
 const before=await inspect();
 if(!valid(before,'INSPECTED')||before.complete&&!complete(before))fail('GAS7_PROVISION_INSPECTION_INVALID');
 let observed=before;
 if(!before.complete){
  // The actual server lock and exact-plan missing-only writes remain the
  // authority. Never regenerate a retained nonce.
  await qualify();
  let after=null,unknown=false;
  try{
   after=await apply({phase:'apply',plan,nonceSeed:before.nonceMissing?newNonce():null,
    providerReadKey:provisioning.providerReadKey,providerWriteKey:provisioning.providerWriteKey});
  }catch(e){if(e?.message!=='GAS7_COMMISSION_TRANSPORT_UNKNOWN')throw e;unknown=true;}
  if(!unknown&&(!complete(after,'CONFIGURED')||after.registryState!==before.registryState))
   fail('GAS7_PROVISION_RECEIPT_UNKNOWN');
  observed=await inspect();
  if(!complete(observed)||observed.registryState!==before.registryState||
    !unknown&&!sameFlags(observed,after))fail(unknown?'GAS7_PROVISION_APPLY_UNSETTLED':'GAS7_PROVISION_READBACK_UNKNOWN');
 }
 let genesis;
 if(initializeOwner===true){
  try{
   const finished=await finishGreenfieldGenesis({record:provisioning.record,targetRef:plan.profile.targetRef,observed,
    bootstrap:async parameters=>{await qualify();return bootstrap(parameters);},inspect});
   observed=finished.observed;genesis=finished.genesis;
  }catch(e){
   // A missing transport acknowledgement is not a negative receipt.
   // Authoritative ACTIVE + exact owner/UID/floor and plan seal is enough
   // to preserve that existing account; never claim an unobserved receipt.
   if(e?.message!=='GAS7_COMMISSION_TRANSPORT_UNKNOWN')throw e;
   const settled=await inspect();
   if(!complete(settled)||settled.registryState!=='ACTIVE'||!sameFlags(settled,observed))
    fail('GAS7_GENESIS_UNSETTLED');
   observed=settled;genesis='ALREADY_ACTIVE';
  }
 }
 await qualify();
 const final=await inspect();
 if(!complete(final)||final.registryState!==observed.registryState||!sameFlags(final,observed)||
   initializeOwner===true&&final.registryState!=='ACTIVE')fail('GAS7_PROVISION_FINAL_READBACK_UNKNOWN');
 return {state:'CONFIGURED',sourceSha,commissioningMode:mode,registryState:final.registryState,
  ...(genesis===undefined?{}:{genesis}),profilePresent:true,noncePresent:true,
  bootstrapPresent:final.bootstrapPresent,providerReadPresent:final.providerReadPresent,providerWritePresent:final.providerWritePresent};
}
