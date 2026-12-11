import {randomUUID} from 'node:crypto';
import {digest} from '../../core/contracts.mjs';
import {verifySchemaTarget} from '../../core/schema_profile.mjs';

// One durable local execution gate, using the existing SQL receipts store.
// Bounded overlapping ordinary requests; exclusive backup/admin operations.
// No process may treat a foreign or orphaned durable marker as settled.
// A persistent GAS7 P22 claim protects the exact externally admitted floor.
// No GAS7 RPC belongs to withFence/readiness. Only explicit private control
// operations may acquire or release that claim; no timeout-based unlock.
const key='iam:normal-plane:v1';
const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,180}$/.test(x);
const sha=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const exact=(v,k)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.hasOwn(v,x));
const equal=(a,b)=>digest(a)===digest(b);
const err=(code,status=503)=>{const e=Error(code);e.code=code;e.status=status;throw e;};
const states=['CLOSED','OPENING','OPEN','DRAINING','CLOSE_PENDING'];
const capacity=8;
const ordinaryCore=new Set(['request:/_iam/r1/enroll/challenge','request:/_iam/r1/enroll/complete',
 'request:/_iam/r1/resume/challenge','request:/_iam/r1/resume/complete','request:/_iam/r1/session/logout',
 'request:/_iam/r1/catalog/head','request:/_iam/r1/catalog/snapshot']);
// Keep the existing empty and single-marker representation; old readers
// reject a multi-marker state rather than accidentally opening it.
const entries=a=>a===null?[]:Array.isArray(a)?a:[a];
const packed=a=>a.length===0?null:a.length===1?a[0]:a;

export function createNormalPlane({repository,expectedDatabase,scope,epoch,targetRef,principal,control,readFloor,track,uuid=randomUUID,ordinaryRequest=()=>false,waitDrain=()=>new Promise(resolve=>setTimeout(resolve,50)),finishFirstActivation=async()=>{}}){
 if(![expectedDatabase,scope,epoch,targetRef,principal].every(id)||
  [repository?.transaction,control?.openNormal,control?.normalStatus,control?.closeNormal,readFloor,track,uuid,ordinaryRequest,waitDrain,finishFirstActivation].some(f=>typeof f!=='function'))err('IAM_NORMAL_PLANE_CONFIG');
 const validHead=h=>exact(h,['scope','epoch','sequence','digest','operationId'])&&h.scope===scope&&h.epoch===epoch&&
  Number.isSafeInteger(h.sequence)&&h.sequence>=1&&sha(h.digest)&&id(h.operationId);
 function canonicalClaim(c){
  if(!exact(c,['operationId','targetRef','kind','principal','floor','binding'])||!id(c.operationId)||
   c.targetRef!==targetRef||c.kind!=='P22'||c.principal!==principal||c.binding!=='normal-plane'||!validHead(c.floor))err('IAM_NORMAL_CLAIM_INVALID');
  const h=c.floor;
  return {operationId:c.operationId,targetRef,kind:'P22',principal,floor:{scope,epoch,sequence:h.sequence,digest:h.digest,operationId:h.operationId},binding:'normal-plane'};
 }
 const local=new Map();let gateTail=Promise.resolve();
 const ordinary=p=>ordinaryCore.has(p)||p.startsWith('request:')&&ordinaryRequest(p.slice(8))===true;
 const allLocal=a=>entries(a).every(x=>local.has(x.operationId)&&equal(local.get(x.operationId),x));
 const validActive=a=>exact(a,['operationId','purpose'])&&id(a.operationId)&&typeof a.purpose==='string'&&a.purpose.length<=256;
 function validActives(a){
  const list=entries(a);
  return list.length<=capacity&&(!Array.isArray(a)||list.length>=2)&&list.every(validActive)&&
   new Set(list.map(x=>x.operationId)).size===list.length&&
   (list.length<=1||list.every(x=>ordinary(x.purpose)));
 }
 function closedReceipt(s){return 'normal-close-'+digest({claim:canonicalClaim(s.claim),state:'DRAINED',scope,epoch,targetRef});}
 function checked(s){
  const keys=['version','scope','epoch','targetRef','phase','head','operationId','claim','active','closeReceipt'];
  if(Object.hasOwn(s??{},'autoOwner'))keys.push('autoOwner');
  if(!exact(s,keys)||Object.hasOwn(s,'autoOwner')&&(!id(s.autoOwner)||s.phase==='OPEN')||
   s.version!==1||s.scope!==scope||s.epoch!==epoch||s.targetRef!==targetRef||!states.includes(s.phase)||!validHead(s.head))err('IAM_NORMAL_STATE_INVALID');
  if(s.phase==='CLOSED'){
   if(s.operationId!==null||s.claim!==null||s.active!==null||s.closeReceipt!==null)err('IAM_NORMAL_STATE_INVALID');
  }else if(s.phase==='OPENING'){
   if(!id(s.operationId)||s.claim!==null||s.active!==null||s.closeReceipt!==null)err('IAM_NORMAL_STATE_INVALID');
  }else{
   const c=canonicalClaim(s.claim);
   if(s.operationId!==c.operationId||!equal(s.head,c.floor)||!validActives(s.active))err('IAM_NORMAL_STATE_INVALID');
   if(s.phase==='CLOSE_PENDING'){
    if(s.active!==null||s.closeReceipt!==closedReceipt(s))err('IAM_NORMAL_STATE_INVALID');
   }else if(s.closeReceipt!==null)err('IAM_NORMAL_STATE_INVALID');
  }
  return s;
 }
 const nextClosed=(head,owner=null)=>({version:1,scope,epoch,targetRef,phase:'CLOSED',head,operationId:null,claim:null,active:null,closeReceipt:null,...(owner===null?{}:{autoOwner:owner})});
 function owned(s,owner){if(!s||(s.autoOwner??null)!==owner)err('IAM_NORMAL_AUTO_OWNED');return s;}
 function clearOwner(s){const {autoOwner,...plain}=s;return plain;}
 async function locked(fn,{readOnly=false,virgin=false}={}){
  const attempt=onSettlement=>repository.transaction(async c=>{
   await verifySchemaTarget(c,expectedDatabase);
   const rows=(await c.query("SELECT revision,recovery_status FROM p22_stage26.iam_security_state WHERE scope='global'"+(readOnly?'':' FOR UPDATE'))).rows;
   if(rows.length!==1||(!virgin&&rows[0].recovery_status!=='READY'))err('IAM_RECOVERY_CLOSED');
   const found=(await c.query('SELECT fingerprint,payload FROM p22_stage26.receipts WHERE key=$1'+(readOnly?'':' FOR UPDATE'),[key])).rows;
   if(found.length>1)err('IAM_NORMAL_STATE_INVALID');
   const row=found[0];let s=null;
   if(row){if(row.fingerprint!==digest(row.payload))err('IAM_NORMAL_STATE_INVALID');s=checked(row.payload);}
   const save=async value=>{
    checked(value);
    const result=await c.query('INSERT INTO p22_stage26.receipts(key,fingerprint,payload) VALUES($1,$2,$3) ON CONFLICT(key) DO UPDATE SET fingerprint=EXCLUDED.fingerprint,payload=EXCLUDED.payload RETURNING fingerprint',[key,digest(value),value]);
    if(result.rows.length!==1||result.rows[0].fingerprint!==digest(value))err('IAM_NORMAL_WRITE_UNKNOWN');
   };
   return fn({c,s,save,security:rows[0]});
  },{readOnly,applyFailureInjection:false,onSettlement});
  // Retry only short local gate SQL after actual ROLLED_BACK acknowledgement.
  // No replay of a request callback, remote effect or uncertain commit.
  const run=async()=>{
   for(let i=0;;i++){
    let outcome=null;
    try{return await attempt(v=>{outcome=v;});}
    catch(e){if(i>=2||outcome!=='ROLLED_BACK'||!['40001','40P01'].includes(e?.code))throw e;}
   }
  };
  if(readOnly)return run();
  // Serialize only the short local control transactions, not request work.
  // No remote calls occur under this queue or the SQL gate lock.
  const task=gateTail.then(run);gateTail=task.catch(()=>{});return task;
 }
 function need(s,phase){if(!s||s.phase!==phase)err('IAM_NORMAL_PLANE_CLOSED');return s;}
 function monotonic(old,h){return h.sequence>old.sequence||h.sequence===old.sequence&&equal(h,old);}
 // Only the explicit protected initial-install executor calls this after its
 // real schema/virgin-target check and authenticated external genesis claim.
 // It cannot reopen READY or a restored target, or overwrite an existing gate.
 async function initialize({head,verifyVirgin,owner=null}){
  if(!validHead(head)||head.sequence!==1||typeof verifyVirgin!=='function'||owner!==null&&!id(owner))err('IAM_NORMAL_GENESIS_REQUIRED');
  return locked(async({c,s,save,security})=>{
   if(s||security.recovery_status!=='QUARANTINED'||String(security.revision)!=='0')err('IAM_NORMAL_GENESIS_REQUIRED');
   if(await verifyVirgin(c)!==true)err('IAM_NORMAL_GENESIS_REQUIRED');
   await save(nextClosed(head,owner));
   const q=await c.query("UPDATE p22_stage26.iam_security_state SET recovery_status='READY',updated_at=CURRENT_TIMESTAMP WHERE scope='global' AND revision=0 AND recovery_status='QUARANTINED' RETURNING revision");
   if(q.rows.length!==1||String(q.rows[0].revision)!=='0')err('IAM_NORMAL_GENESIS_REQUIRED');
   return {state:'CLOSED',head};
  },{virgin:true});
 }
 async function publishOpen(operationId,raw,owner=null){
  const c=canonicalClaim(raw);if(c.operationId!==operationId)err('IAM_NORMAL_CLAIM_INVALID');
  await readFloor(c.floor); // real Docs read, exact floor, before any opening
  return locked(async({c:db,s,save})=>{
   owned(need(s,'OPENING'),owner);
   if(s.operationId!==operationId||!monotonic(s.head,c.floor))err('IAM_NORMAL_HEAD_ROLLBACK');
   if(owner!==null)await finishFirstActivation(db,owner,c.floor);
   await save({...clearOwner(s),phase:'OPEN',head:c.floor,claim:c});
   return {state:'OPEN',head:c.floor,operationId};
  });
 }
 async function open(owner=null){
  const operationId=uuid();if(!id(operationId))err('IAM_NORMAL_CLAIM_INVALID');
  await locked(async({s,save})=>{owned(need(s,'CLOSED'),owner);await save({...s,phase:'OPENING',operationId});});
  // No resend on uncertain acquisition. Durable OPENING names the sole claim.
  return publishOpen(operationId,await control.openNormal(operationId),owner);
 }
 async function reconcileOpen(owner=null){
  const operationId=await locked(({s})=>owned(need(s,'OPENING'),owner).operationId,{readOnly:true});
  const r=await control.normalStatus(operationId);
  if(r?.state!=='ACTIVE'||r.receipt!==null)err('IAM_NORMAL_OPEN_UNKNOWN');
  return publishOpen(operationId,r.claim,owner);
 }
 async function prepareClose(owner){
  return locked(async({s,save})=>{
   if(!s||!['OPEN','DRAINING','CLOSE_PENDING'].includes(s.phase))err('IAM_NORMAL_PLANE_CLOSED');
   owned(s,owner);
   if(s.phase==='CLOSE_PENDING')return {s,fresh:false};
   if(s.active!==null){
    if(s.phase==='OPEN')await save({...s,phase:'DRAINING'});
    return {s:null,fresh:false};
   }
   const next={...s,phase:'CLOSE_PENDING',closeReceipt:closedReceipt(s)};
   await save(next);return {s:next,fresh:true};
  });
 }
 async function confirmClose(s,receipt){
  const claim=canonicalClaim(s.claim);
  if(!receipt||receipt.outcome!=='SETTLED'||receipt.receiptId!==s.closeReceipt||
   !equal(canonicalClaim(receipt.claim),claim))err('IAM_NORMAL_CLOSE_UNKNOWN');
  return locked(async({c,s:current,save})=>{
   need(current,'CLOSE_PENDING');
   if(!equal(current,s))err('IAM_NORMAL_CLOSE_UNKNOWN');
   const proof={claim,receiptId:s.closeReceipt,outcome:'SETTLED'};
   const prior=(await c.query('SELECT fingerprint,payload FROM p22_stage26.receipts WHERE key=$1',[s.closeReceipt])).rows[0];
   if(prior){if(prior.fingerprint!==digest(proof)||!equal(prior.payload,proof))err('IAM_NORMAL_CLOSE_UNKNOWN');}
   else await c.query('INSERT INTO p22_stage26.receipts(key,fingerprint,payload) VALUES($1,$2,$3)',[s.closeReceipt,digest(proof),proof]);
   await save(nextClosed(s.head,s.autoOwner??null));return {state:'CLOSED',head:s.head,receiptId:s.closeReceipt};
  });
 }
 async function close(owner=null){
  const {s,fresh}=await prepareClose(owner);
  if(!s)return {state:'DRAINING'};
  if(!fresh)return reconcileClose(owner);
  // Local durable CLOSED_PENDING + no active request precede this one RPC.
  return confirmClose(s,await control.closeNormal(canonicalClaim(s.claim),s.closeReceipt));
 }
 async function reconcileClose(owner=null){
  const s=await locked(({s})=>owned(need(s,'CLOSE_PENDING'),owner),{readOnly:true});
  const r=await control.normalStatus(s.operationId);
  if(r?.state!=='SETTLED'||!equal(canonicalClaim(r.claim),canonicalClaim(s.claim)))err('IAM_NORMAL_CLOSE_UNKNOWN');
  return confirmClose(s,r.receipt);
 }
 // Explicit operator continuation after independent ACTIVE readback of the
 // exact claim, not an automatic retry, timeout or blind unlock.
 async function finishConfirmedClose(){
  const s=await locked(({s})=>owned(need(s,'CLOSE_PENDING'),null),{readOnly:true});
  const r=await control.normalStatus(s.operationId);
  if(!equal(canonicalClaim(r?.claim),canonicalClaim(s.claim)))err('IAM_NORMAL_CLOSE_UNKNOWN');
  if(r.state==='SETTLED')return confirmClose(s,r.receipt);
  if(r.state!=='ACTIVE'||r.receipt!==null)err('IAM_NORMAL_CLOSE_UNKNOWN');
  return confirmClose(s,await control.closeNormal(canonicalClaim(s.claim),s.closeReceipt));
 }
 function purposeName(p){
  if(p?.kind==='request'&&typeof p.path==='string'&&/^\/_iam\/r1\/[a-zA-Z0-9_/-]{1,180}$/.test(p.path)&&p.path!=='/_iam/r1/p22/admin/release-prepare')return 'request:'+p.path;
  if(p?.kind==='backup'&&['create','verify','restore-test','list'].includes(p.action))return 'backup:'+p.action;
  err('IAM_NORMAL_PURPOSE_DENIED');
 }
 async function withFence(purpose,perform){
  const p=purposeName(purpose),operationId=uuid();
  if(typeof perform!=='function'||!id(operationId))err('IAM_NORMAL_CLAIM_INVALID');
  if(local.size>=capacity||local.has(operationId))err('IAM_EFFECT_BUSY',409);
  const active={operationId,purpose:p};local.set(operationId,active);
  try{
   const head=await locked(async({s,save})=>{
    need(s,'OPEN');const list=entries(s.active);
    // Another process (or an interrupted predecessor) may own a marker.
    // Never admit over an unowned/unknown effect; no timeout clears it.
    if(!allLocal(s.active))err('IAM_EFFECT_BUSY',409);
    if(list.length>=capacity||list.some(x=>x.operationId===operationId)||
       list.length&&(!ordinary(p)||list.some(x=>!ordinary(x.purpose))))err('IAM_EFFECT_BUSY',409);
    await save({...s,active:packed([...list,active])});return s.head;
   });
   // The existing tracker must acknowledge every effect before removing
   // just this operation. Other markers and the external floor stay intact.
   const result=await track(()=>perform(head),{allowKnownRollback:ordinaryCore.has(p)});
   await locked(async({s,save})=>{
    const list=entries(s?.active??null),found=list.find(x=>x.operationId===operationId);
    if(!s||!['OPEN','DRAINING'].includes(s.phase)||!equal(s.head,head)||!found||!equal(found,active))err('IAM_NORMAL_SETTLEMENT_UNKNOWN');
    await save({...s,active:packed(list.filter(x=>x.operationId!==operationId))});
   });
   if(result.error)throw result.error;
   return result.value;
  }finally{local.delete(operationId);}
 }
 async function inspect(){
  return locked(({s,security})=>({
   state:security.recovery_status!=='READY'?'QUARANTINED':s?.phase??'MISSING',
   initialized:s!==null,head:s?.head??null,operationId:s?.operationId??null,active:s?.active!==null&&s?.active!==undefined,...(s?.autoOwner?{autoOwner:s.autoOwner}:{})
  }),{readOnly:true,virgin:true});
 }
 async function assertClosed(owner=null){return locked(({s})=>{owned(need(s,'CLOSED'),owner);return true;},{readOnly:true});}
 // The automatic cycle may acquire only a currently OPEN plane. Its durable
 // owner survives intermediate states; private controls cannot steal it.
 // An unknown settlement is deliberately not replayed or reopened.
 async function autoEnrollmentCycle(perform){
  if(typeof perform!=='function')err('IAM_NORMAL_AUTO_INVALID');
  const owner=uuid();if(!id(owner))err('IAM_NORMAL_AUTO_INVALID');
  await locked(async({s,save})=>{
   owned(need(s,'OPEN'),null);
   if(!allLocal(s.active))err('IAM_EFFECT_BUSY',409);
   await save({...s,phase:'DRAINING',autoOwner:owner});
  });
  for(let i=0;;i++){
   let result;
   try{result=await close(owner);}catch(e){
    // Reconcile only an exact already-settled remote close, never resend.
    if((await inspect()).state!=='CLOSE_PENDING')throw e;
    result=await reconcileClose(owner);
   }
   if(result.state==='CLOSED')break;
   if(i>=100){
    // No remote close was attempted while DRAINING. Cancel only if every
    // remaining marker still belongs to a known in-flight local operation.
    await locked(async({s,save})=>{
     owned(need(s,'DRAINING'),owner);
     if(allLocal(s.active))await save({...clearOwner(s),phase:'OPEN'});
    });
    err('IAM_EFFECT_BUSY',409);
   }
   await waitDrain();
  }
  await perform(owner);
  try{return await open(owner);}catch(e){
   // A lost ACK permits exact readback, not a second acquisition.
   if((await inspect()).state!=='OPENING')throw e;
   return reconcileOpen(owner);
  }
 }
 async function readiness(){try{
  const head=await locked(({s})=>{need(s,'OPEN');if(!allLocal(s.active)||entries(s.active).some(x=>!ordinary(x.purpose)))err('IAM_EFFECT_BUSY');return s.head;},{readOnly:true});
  await readFloor(head);return true;
 }catch{return false;}}
 return Object.freeze({initialize,open,reconcileOpen,close,reconcileClose,finishConfirmedClose,withFence,assertClosed,readiness,inspect,autoEnrollmentCycle});
}
