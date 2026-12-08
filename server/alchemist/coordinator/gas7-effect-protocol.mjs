// Shared with GAS7. All methods are called under the existing GAS7 authority
// ScriptLock; no lock reacquisition, timeout-based release or second writer.
// The one protected property is outside restored P22 SQL / registry snapshots.
const fail=code=>{throw Error(code);};
const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,180}$/.test(x);
const sha=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const exact=(v,k)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.prototype.hasOwnProperty.call(v,x));
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
export function createGas7EffectState({storePort,scope,epoch,targetRef}){
 if(![scope,epoch,targetRef].every(id)||[storePort?.get,storePort?.set].some(f=>typeof f!=='function'))fail('COMMON_EFFECT_CONFIG');
 const key='gas7.iam.effect.v1';
 const headKeys=['scope','epoch','sequence','digest','operationId'];
 const claimKeys=['operationId','targetRef','kind','principal','floor','binding'];
 const outcomes=['SETTLED','NOT_STARTED','DENIED','PASS','FAIL'];
 const startupOutcomes=['SETTLED','NOT_STARTED','DENIED'];
 const validHead=h=>exact(h,headKeys)&&h.scope===scope&&h.epoch===epoch&&
  Number.isSafeInteger(h.sequence)&&h.sequence>=1&&sha(h.digest)&&id(h.operationId);
 function validClaim(c){
  return exact(c,claimKeys)&&id(c.operationId)&&c.targetRef===targetRef&&
   ['P22','MANUAL','DEPLOY'].includes(c.kind)&&id(c.principal)&&validHead(c.floor)&&
   typeof c.binding==='string'&&c.binding.length>0&&c.binding.length<=512;
 }
 function load(){
  const raw=storePort.get(key);let s;
  try{s=JSON.parse(raw);}catch{fail('COMMON_EFFECT_STATE_REQUIRED');}
  // Existing v1 state with no startup fields is valid and means no child.
  const legacy=exact(s,['version','scope','epoch','targetRef','active','last']);
  if(legacy)s={...s,startup:null,startupLast:null};
  if(!exact(s,['version','scope','epoch','targetRef','active','last','startup','startupLast'])||s.version!==1||
    s.scope!==scope||s.epoch!==epoch||s.targetRef!==targetRef||
    s.active!==null&&!validClaim(s.active)||
    s.last!==null&&(!exact(s.last,['claim','outcome','receiptId'])||!validClaim(s.last.claim)||
      !outcomes.includes(s.last.outcome)||!id(s.last.receiptId)))
   fail('COMMON_EFFECT_STATE_REQUIRED');
  const parent=s.active;
  const validStartup=c=>validClaim(c)&&c.kind==='P22'&&c.binding==='startup'&&
    parent&&['DEPLOY','MANUAL'].includes(parent.kind)&&c.operationId!==parent.operationId&&equal(c.floor,parent.floor);
  if(s.startup!==null&&(!exact(s.startup,['parentOperationId','claim'])||
      s.startup.parentOperationId!==parent?.operationId||!validStartup(s.startup.claim))||
    s.startupLast!==null&&(!exact(s.startupLast,['parentOperationId','claim','outcome','receiptId'])||
      s.startupLast.parentOperationId!==parent?.operationId||!validStartup(s.startupLast.claim)||
      !startupOutcomes.includes(s.startupLast.outcome)||!id(s.startupLast.receiptId))||
    s.startup!==null&&s.startupLast!==null&&s.startup.claim.operationId===s.startupLast.claim.operationId)
    fail('COMMON_EFFECT_STATE_REQUIRED');
  return s;
 }
 function save(s){
  const raw=JSON.stringify(s);storePort.set(key,raw);
  if(storePort.get(key)!==raw)fail('COMMON_EFFECT_WRITE_UNKNOWN');
 }
 function initialize(){
  // Private bootstrap only, with actual OWNER proof at caller; never HTTP.
  if(storePort.get(key)!==null)fail('COMMON_EFFECT_ALREADY_INITIALIZED');
  save({version:1,scope,epoch,targetRef,active:null,last:null,startup:null,startupLast:null});
 }
 function floor(current){
  const h={scope:current.record.scope,epoch:current.record.epoch,sequence:current.record.sequence,
    digest:current.digest,operationId:current.record.operationId};
  if(!validHead(h))fail('COMMON_EFFECT_CURRENT_REQUIRED');return h;
 }
 function assertIdle(){if(load().active!==null)fail('COMMON_EFFECT_BUSY');return true;}
 function claim(current,{operationId,kind,principal,binding}){
  const s=load(),c={operationId,targetRef,kind,principal,floor:floor(current),binding};
  if(!validClaim(c))fail('COMMON_EFFECT_CLAIM_INVALID');
  // The R1 process calls admit() before opening its HTTP listener. During a
  // protected restart/deploy, allow only its existing startup read/check
  // callback under the SAME parent floor. No ordinary P22 request, backup,
  // authority mutation or second deploy can run until the parent is settled.
  if(s.active&&['DEPLOY','MANUAL'].includes(s.active.kind)&&kind==='P22'&&binding==='startup'){
    if(s.startup!==null||s.startupLast?.claim.operationId===operationId||
      s.active.operationId===operationId||s.last?.claim.operationId===operationId||
      !equal(c.floor,s.active.floor))fail('COMMON_EFFECT_BUSY');
    save({...s,startup:{parentOperationId:s.active.operationId,claim:c}});return c;
  }
  // No replay of an active or already completed operation as a new permit.
  if(s.active!==null||s.last?.claim.operationId===operationId)fail('COMMON_EFFECT_BUSY');
  save({...s,active:c,startup:null,startupLast:null});return c;
 }
 function assertClaim(current,c){
  const s=load();
  if(!validClaim(c)||!(equal(s.active,c)||equal(s.startup?.claim,c))||!equal(c.floor,floor(current)))fail('COMMON_EFFECT_CLAIM_MISMATCH');
  return true;
 }
 function finish(current,c,{outcome,receiptId}){
  if(!validClaim(c)||!['SETTLED','NOT_STARTED','DENIED','PASS','FAIL'].includes(outcome)||!id(receiptId))fail('COMMON_EFFECT_FINISH_INVALID');
  // A persistent normal-plane claim is released only by the authenticated
  // P22 control executor's exact durable drain receipt. No generic request
  // settlement, expiry or timeout may release it.
  if(c.kind==='P22'&&c.binding==='normal-plane'){
   // Same canonical digest as the P22 durable closed receipt. The verified
   // workload is the existing trusted SQL settlement authority.
   const canonical=v=>Array.isArray(v)?'['+v.map(canonical).join(',')+']':
    v&&typeof v==='object'?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}':JSON.stringify(v);
   if(outcome!=='SETTLED'||typeof storePort.sha256!=='function'||
      receiptId!=='normal-close-'+storePort.sha256(canonical({claim:c,state:'DRAINED',scope,epoch,targetRef})))
    fail('COMMON_EFFECT_FINISH_INVALID');
  }
  const s=load(),last={claim:c,outcome,receiptId};
  if(equal(s.last,last))return last; // exact readback, never clears another claim
  if(s.startupLast&&equal({claim:s.startupLast.claim,outcome:s.startupLast.outcome,receiptId:s.startupLast.receiptId},last))return last;
  assertClaim(current,c);
  if(c.kind==='P22'&&!startupOutcomes.includes(outcome)||
     c.kind!=='P22'&&!['PASS','FAIL'].includes(outcome))fail('COMMON_EFFECT_FINISH_INVALID');
  if(equal(s.startup?.claim,c)){
    save({...s,startup:null,startupLast:{parentOperationId:s.active.operationId,...last}});return last;
  }
  if(s.startup!==null)fail('COMMON_EFFECT_STARTUP_UNSETTLED');
  // Normal new R1 release is not finished before its actual startup check.
  // MANUAL release readback does not claim application readiness.
  if(c.kind==='DEPLOY'&&outcome==='PASS'&&s.startupLast?.outcome!=='SETTLED')fail('COMMON_EFFECT_STARTUP_UNSETTLED');
  save({...s,active:null,last,startup:null,startupLast:null});return last;
 }
 return Object.freeze({initialize,assertIdle,claim,assertClaim,finish,read:load});
}
