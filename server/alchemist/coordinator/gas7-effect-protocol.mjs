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
  if(!exact(s,['version','scope','epoch','targetRef','active','last'])||s.version!==1||
    s.scope!==scope||s.epoch!==epoch||s.targetRef!==targetRef||
    s.active!==null&&!validClaim(s.active)||
    s.last!==null&&(!exact(s.last,['claim','outcome','receiptId'])||!validClaim(s.last.claim)||
      !['SETTLED','NOT_STARTED','DENIED','PASS','FAIL'].includes(s.last.outcome)||!id(s.last.receiptId)))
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
  save({version:1,scope,epoch,targetRef,active:null,last:null});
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
  // No replay of an active or already completed operation as a new permit.
  if(s.active!==null||s.last?.claim.operationId===operationId)fail('COMMON_EFFECT_BUSY');
  save({...s,active:c});return c;
 }
 function assertClaim(current,c){
  if(!validClaim(c)||!equal(load().active,c)||!equal(c.floor,floor(current)))fail('COMMON_EFFECT_CLAIM_MISMATCH');
  return true;
 }
 function finish(current,c,{outcome,receiptId}){
  if(!validClaim(c)||!['SETTLED','NOT_STARTED','DENIED','PASS','FAIL'].includes(outcome)||!id(receiptId))fail('COMMON_EFFECT_FINISH_INVALID');
  const s=load(),last={claim:c,outcome,receiptId};
  if(equal(s.last,last))return last; // exact readback, never clears another claim
  assertClaim(current,c);
  if(c.kind==='P22'&&!['SETTLED','NOT_STARTED','DENIED'].includes(outcome)||
     c.kind!=='P22'&&!['PASS','FAIL'].includes(outcome))fail('COMMON_EFFECT_FINISH_INVALID');
  save({...s,active:null,last});return last;
 }
 return Object.freeze({initialize,assertIdle,claim,assertClaim,finish,read:load});
}
