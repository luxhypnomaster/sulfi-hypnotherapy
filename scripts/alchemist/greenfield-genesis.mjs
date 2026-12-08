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
