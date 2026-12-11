import {randomUUID} from 'node:crypto';
import {AsyncLocalStorage} from 'node:async_hooks';
const fail=code=>{const e=new Error(code);e.code=code;e.status=503;throw e;};
const exact=(v,k)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.hasOwn(v,x));
const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,180}$/.test(x);
const sha=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const deniedCodes=new Set(['AUTH_REQUIRED','SESSION_REVOKED','IAM_ENROLLMENT_DENIED','IAM_PROOF_DENIED',
 'IAM_RESUME_DENIED','IAM_ENROLLMENT_PENDING','IAM_STEP_UP_REQUIRED','IAM_EXTERNAL_GRANT_DENIED','IAM_REQUEST_INVALID',
 'IAM_RATE_LIMITED','IAM_PENDING_CONFLICT','IAM_PENDING_CAPACITY','PUBLISH_DENIED','ADMIN_SCOPE_DENIED','SCOPE_DENIED','IAM_CONTENT_SECURITY_DENIED',
 'IAM_SECURITY_DENIED','IAM_SECURITY_INVALID','IAM_SECURITY_VERSION_CHANGED','IAM_RELEASE_PREPARATION_DENIED','BACKUP_DENIED']);
const effects=new AsyncLocalStorage();
// Trusted repository uses the actual SQL COMMIT/ROLLBACK acknowledgement;
// never infer settlement from HTTP status or client-provided proof.
export async function trackGas7Transaction(run){
 const state=effects.getStore();
 if(!state)return run(()=>{});
 state.inFlight++;state.transactions++;
 let settled=false,lastOutcome=null;
 try{return await run(outcome=>{
  lastOutcome=outcome;settled=outcome==='COMMITTED'||outcome==='ROLLED_BACK';
  if(!settled)state.uncertain=true;
 });}catch(e){
  if(lastOutcome==='ROLLED_BACK'&&e&&typeof e==='object')state.rollbackErrors?.add(e);
  throw e;
 }finally{state.inFlight--;if(!settled)state.uncertain=true;}
}
// Local settlement uses the same transaction tracking, without GAS7 RPC.
export async function trackNormalEffect(perform,{allowKnownRollback=false}={}){
 const state={claim:null,transactions:0,inFlight:0,uncertain:false,rollbackErrors:new WeakSet()};
 let value,error=null;
 try{
  value=await effects.run(state,perform);
  if(state.inFlight||state.uncertain)fail('IAM_EFFECT_SETTLEMENT_UNKNOWN');
 }catch(e){
  if(state.inFlight||state.uncertain)throw e;
  // Exact SQLSTATE + exact thrown object + actual rollback ACK. Only the
  // core request routes (no mutable external effects) opt in. Never retry
  // a business callback or classify a merely similar network/SQL error.
  if(allowKnownRollback===true&&e&&typeof e==='object'&&state.rollbackErrors.has(e)&&['40001','40P01'].includes(e.code)){
   error=Error('IAM_EFFECT_BUSY');error.code='IAM_EFFECT_BUSY';error.status=409;
  }else{
   if(!(e?.gas7NoEffect===true||deniedCodes.has(e?.code)))throw e;
   error=e;
  }
 }
 return {value,error};
}
async function readReply(response,{staff=false}={}){
 if(response.status!==200||!response.body)fail('IAM_EFFECT_TRANSPORT_UNKNOWN');
 const reader=response.body.getReader(),chunks=[];let n=0;
 try{for(;;){const {done,value}=await reader.read();if(done)break;n+=value.byteLength;
  if(n>65536){await reader.cancel();fail('IAM_EFFECT_RESPONSE_LIMIT');}chunks.push(Buffer.from(value));}}
 finally{reader.releaseLock();}
 let v;try{v=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));}catch{fail('IAM_EFFECT_TRANSPORT_UNKNOWN');}
 if(staff&&v?.ok===false&&((v.status===403&&v.error?.code==='GAS7_OPERATION_DENIED')||(v.status===409&&['GAS7_STATE_CONFLICT','COMMON_EFFECT_BUSY'].includes(v.error?.code))))return {staffDenied:v.error.code};
 if(v?.ok!==true||v.status!==200||!v.result)fail(v?.error?.code==='COMMON_EFFECT_BUSY'?'IAM_EFFECT_BUSY':'IAM_EFFECT_NOT_ADMITTED');
 return v.result;
}
// Fixed existing GAS7 /exec transport. No mutating retries; CI and workload
// use distinct actual protected identities, never a MASTER bearer.
function createGas7Rpc({endpoint,targetRef,scope,epoch,principal,readCredential},staff=false){
 if(typeof endpoint!=='string'||!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(endpoint)||
  ![targetRef,scope,epoch,principal].every(id)||typeof readCredential!=='function')fail('IAM_EFFECT_CONFIG');
 async function invoke(operation,parameters){
  const credential=await readCredential();
  if(typeof credential!=='string'||credential.length>(staff?32768:16384)||!credential)fail('IAM_EFFECT_CREDENTIAL_REQUIRED');
  const body=JSON.stringify({version:1,operation,credential,parameters:{targetRef,...parameters}});
  let r;
  try{
   r=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json','Cache-Control':'no-store'},
    body,redirect:'manual',signal:AbortSignal.timeout(20000)});
   // ContentService response redirect is a GET, not a resubmission. Never
   // forward the credential, request body or authorization header.
   if([302,303].includes(r.status)){
    const u=new URL(r.headers.get('location')??'');
    if(u.origin!=='https://script.googleusercontent.com'||u.username||u.password||u.pathname!=='/macros/echo')fail('IAM_EFFECT_REDIRECT_DENIED');
    r=await fetch(u,{method:'GET',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(20000)});
   }
  }catch{fail('IAM_EFFECT_TRANSPORT_UNKNOWN');}
  return readReply(r,{staff});
 }
 return invoke;
}
export function createGas7EffectClient(config){
 const {targetRef,scope,epoch,principal}=config,invoke=createGas7Rpc(config);
 function binding(p){
  if(p?.kind==='request'&&typeof p.path==='string'&&/^\/_iam\/r1\/[a-zA-Z0-9_/-]{1,180}$/.test(p.path))return 'request:'+p.path;
  if(p?.kind==='startup')return 'startup';
  if(p?.kind==='greenfield')return 'control:greenfield';
  if(p?.kind==='backup'&&['create','verify','restore-test','list'].includes(p.action))return 'backup:'+p.action;
  fail('IAM_EFFECT_PURPOSE_DENIED');
 }
 function validClaim(c,operationId,b){
  const f=c?.floor;
  return exact(c,['operationId','targetRef','kind','principal','floor','binding'])&&c.operationId===operationId&&
   c.targetRef===targetRef&&c.kind==='P22'&&c.principal===principal&&c.binding===b&&
   exact(f,['scope','epoch','sequence','digest','operationId'])&&f.scope===scope&&f.epoch===epoch&&
   Number.isSafeInteger(f.sequence)&&f.sequence>=1&&sha(f.digest)&&id(f.operationId);
 }
 async function withFence(purpose,perform){
  const b=binding(purpose),operationId=purpose.operationId??randomUUID();
  if(!id(operationId)||purpose.operationId!==undefined&&!['startup','control:greenfield','request:/_iam/r1/enroll/complete'].includes(b))
   fail('IAM_EFFECT_PURPOSE_DENIED');
  const claim=await invoke('gas7.effectClaim',{operationId,binding:b});
  if(!validClaim(claim,operationId,b))fail('IAM_EFFECT_CLAIM_UNKNOWN');
  let value,error,outcome='SETTLED';
  const state={claim,transactions:0,inFlight:0,uncertain:false};
  try{value=await effects.run(state,()=>perform(claim.floor));
   if(state.inFlight||state.uncertain)fail('IAM_EFFECT_SETTLEMENT_UNKNOWN');}
  catch(e){
   error=e;
   // Only a proven no-effect precondition or a narrowly classified local
   // rejection can settle normally. Unknown remote/SQL commit errors HOLD.
   if(e?.gas7NoEffect===true)outcome='NOT_STARTED';
   else if((purpose.kind==='startup'||purpose.kind==='request'&&deniedCodes.has(e?.code))&&
    !state.inFlight&&!state.uncertain)outcome='DENIED';
   else throw e;
  }
  const receiptId=operationId;
  const expected={claim,outcome,receiptId};
  let receipt;
  try{receipt=await invoke('gas7.effectFinish',expected);}
  catch{
   // Only the existing read-only status route may reconcile a lost ACK.
   // Do not resend finish, acquire a new claim, or repeat the callback.
   const observed=await invoke('gas7.effectStatus',{operationId});
   if(observed?.state!=='SETTLED'||!equal(observed.claim,claim))fail('IAM_EFFECT_FINISH_UNKNOWN');
   receipt=observed.receipt;
  }
  if(!exact(receipt,['claim','outcome','receiptId'])||!equal(receipt,expected))fail('IAM_EFFECT_FINISH_UNKNOWN');
  if(error)throw error;
  return value;
 }
 async function offerEnrollment(binding){
  const state=effects.getStore(),claim=state?.claim;
  if(claim?.binding!=='request:/_iam/r1/enroll/complete'||binding?.purpose!=='REGISTER')fail('IAM_ENROLLMENT_OFFER_DENIED');
  // Only actual verified enrollment evidence, never idToken, resume secret,
  // signature or client-asserted permission. GAS7 stores a pending offer.
  const offer={challengeId:binding.challengeId,issuer:binding.issuer,subject:binding.subject,
   existingUid:binding.existingUid,product:binding.product,iid:binding.iid,
   publicKeySpki:binding.publicKeySpki,keyFingerprint:binding.keyFingerprint,
   evidence:binding.evidence};
  const receipt=await invoke('gas7.enrollmentOffer',{claim,offer});
  if(receipt?.offerId!==offer.challengeId||receipt.state!=='PENDING'||!sha(receipt.offerDigest))fail('IAM_ENROLLMENT_OFFER_UNKNOWN');
  return receipt;
 }
 function releaseClaim(){
  const c=effects.getStore()?.claim;
  if(c?.binding!=='request:/_iam/r1/p22/admin/release-prepare')fail('IAM_RELEASE_PREPARATION_DENIED');
  return c;
 }
 async function releaseDraft({operationId,commitSha}){
  const claim=releaseClaim();
  let r;
  try{r=await invoke('gas7.releasePreparationDraft',{claim,operationId,commitSha});}
  catch{fail('IAM_RELEASE_PREPARATION_DENIED');}
  if(r?.state!=='NEEDS_ARCHIVE'||r.operationId!==operationId||r.commitSha!==commitSha||
   !Number.isSafeInteger(r.validUntil)||r.validUntil<=Date.now())fail('IAM_RELEASE_PREPARATION_DENIED');
  return claim;
 }
 async function publishReleaseArchive({operationId,commitSha,evidence}){
  const claim=releaseClaim();
  let r;
  try{r=await invoke('gas7.releasePreparationPublish',{claim,operationId,commitSha,evidence});}
  catch{r=await invoke('gas7.releasePreparationReadback',{claim,operationId,commitSha});}
  if(r?.state!=='PREPARED'||r.operationId!==operationId||r.commitSha!==commitSha||
   !sha(r.backupReceiptDigest))fail('IAM_RELEASE_PREPARATION_UNKNOWN');
  return r;
 }
 async function readStartupBackup(){
  const claim=effects.getStore()?.claim;
  if(claim?.binding!=='startup')fail('IAM_RELEASE_STARTUP_REQUIRED');
  const r=await invoke('gas7.startupBackup',{claim});
  if(r?.mode==='GREENFIELD'){
   if(!exact(r,['mode','operationId','startupOperationId','database','targetRef','installationAuthorizationRef'])||
    !id(r.operationId)||r.startupOperationId!==claim.operationId||r.targetRef!==targetRef||!id(r.database)||!id(r.installationAuthorizationRef))
     fail('IAM_RELEASE_STARTUP_REQUIRED');
   return r;
  }
  if(!['MASTER_NATIVE','PROTECTED'].includes(r?.mode)||!r.receipt||
   r.mode==='MASTER_NATIVE'&&!id(r.operationId))fail('IAM_RELEASE_STARTUP_REQUIRED');
  return r;
 }
 async function readFirstActivation(q){
  if(!exact(q,['commitSha','operationId','startupOperationId','database','installationAuthorizationRef','authorityDigest'])||
   !/^[a-f0-9]{40}$/.test(q.commitSha)||!sha(q.authorityDigest)||
   ![q.operationId,q.startupOperationId,q.database,q.installationAuthorizationRef].every(id))fail('IAM_FIRST_ACTIVATION_MISMATCH');
  const r=await invoke('gas7.greenfieldActivation',q);
  if(r?.targetRef!==targetRef||r.scope!==scope||r.epoch!==epoch||r.principal!==principal||
    Object.entries(q).some(([k,v])=>r[k]!==v))fail('IAM_FIRST_ACTIVATION_MISMATCH');
  return r;
 }
 async function verifyFirstInitialization(operationId,head){
  if(!id(operationId))fail('IAM_FIRST_ACTIVATION_MISMATCH');
  const r=await invoke('gas7.effectStatus',{operationId});
  if(r?.state!=='SETTLED'||!validClaim(r.claim,operationId,'control:greenfield')||
    Object.keys(r.claim.floor).some(k=>r.claim.floor[k]!==head?.[k])||!exact(r.receipt,['claim','outcome','receiptId'])||
    !equal(r.receipt.claim,r.claim)||r.receipt.outcome!=='SETTLED'||r.receipt.receiptId!==operationId)
    fail('IAM_FIRST_ACTIVATION_UNSETTLED');
  return true;
 }
 async function openNormal(operationId){
  if(!id(operationId))fail('IAM_NORMAL_CLAIM_INVALID');
  const c=await invoke('gas7.effectClaim',{operationId,binding:'normal-plane'});
  if(!validClaim(c,operationId,'normal-plane'))fail('IAM_NORMAL_CLAIM_UNKNOWN');
  return c;
 }
 async function normalStatus(operationId){
  if(!id(operationId))fail('IAM_NORMAL_CLAIM_INVALID');
  const r=await invoke('gas7.effectStatus',{operationId});
  if(!validClaim(r?.claim,operationId,'normal-plane')||
   !['ACTIVE','SETTLED'].includes(r.state)||r.state==='ACTIVE'&&r.receipt!==null||
   r.state==='SETTLED'&&(!exact(r.receipt,['claim','outcome','receiptId'])||!equal(r.receipt.claim,r.claim)||
    r.receipt.outcome!=='SETTLED'||!/^normal-close-[a-f0-9]{64}$/.test(r.receipt.receiptId)))fail('IAM_NORMAL_STATUS_UNKNOWN');
  return r;
 }
 async function closeNormal(claim,receiptId){
  if(!validClaim(claim,claim?.operationId,'normal-plane')||!/^normal-close-[a-f0-9]{64}$/.test(receiptId))fail('IAM_NORMAL_CLOSE_UNKNOWN');
  const expected={claim,outcome:'SETTLED',receiptId};let r;
  try{r=await invoke('gas7.effectFinish',expected);}
  catch{
   const status=await normalStatus(claim.operationId);
   if(status.state!=='SETTLED')fail('IAM_NORMAL_CLOSE_UNKNOWN');
   r=status.receipt;
  }
  if(!equal(r,expected))fail('IAM_NORMAL_CLOSE_UNKNOWN');
  return r;
 }
 // Only this exact action can use the human's independent, one-use proof.
 // Never forward the P22 bearer, machine token or arbitrary RPC operation.
 async function publishStaff(q){
  if(!exact(q,['targetRef','operation','requestId','expectedDigest','request','proof'])||q.targetRef!==targetRef||
     q.operation!=='STAFF_ADMIT'||!id(q.requestId)||!sha(q.expectedDigest)||
     !exact(q.proof,['challengeId','idToken','signature']))fail('IAM_STAFF_REQUEST_INVALID');
  const rpc=createGas7Rpc({...config,readCredential:async()=>JSON.stringify(q.proof)},true);
  return rpc('gas7.authorityMutate',q);
 }
 return Object.freeze({withFence,offerEnrollment,releaseDraft,publishReleaseArchive,readStartupBackup,openNormal,normalStatus,closeNormal,publishStaff,readFirstActivation,verifyFirstInitialization});
}

// Operator-side companion for the existing GitHub delivery route only. The
// executor must actually drain old writers, establish backup/rollback and
// protected GAS7 admission before claim. No provider mutation here.
export function createGas7DeployInterlock(config){
 const {targetRef,scope,epoch,principal}=config,invoke=createGas7Rpc(config);
 function check(c,operationId,commitSha){
  const f=c?.floor;
  if(!exact(c,['operationId','targetRef','kind','principal','floor','binding'])||c.operationId!==operationId||
   c.targetRef!==targetRef||c.kind!=='DEPLOY'||c.principal!==principal||c.binding!=='deploy:'+commitSha||
   !exact(f,['scope','epoch','sequence','digest','operationId'])||f.scope!==scope||f.epoch!==epoch||
   !Number.isSafeInteger(f.sequence)||f.sequence<1||!sha(f.digest)||!id(f.operationId))fail('IAM_DEPLOY_CLAIM_UNKNOWN');
  return c;
 }
 async function claim({operationId,commitSha}){
  if(!id(operationId)||!(/^[a-f0-9]{40}$/).test(commitSha??''))fail('IAM_DEPLOY_PIN_REQUIRED');
  // Caller retains operationId before request; if unknown, status only.
  return check(await invoke('gas7.effectClaim',{operationId,binding:'deploy:'+commitSha}),operationId,commitSha);
 }
 async function status({operationId,commitSha}){
  if(!id(operationId)||!(/^[a-f0-9]{40}$/).test(commitSha??''))fail('IAM_DEPLOY_PIN_REQUIRED');
  const r=await invoke('gas7.effectStatus',{operationId}),c=check(r?.claim,operationId,commitSha);
  if(!['ACTIVE','SETTLED'].includes(r.state)||r.state==='ACTIVE'&&r.receipt!==null||
   r.state==='SETTLED'&&(!exact(r.receipt,['claim','outcome','receiptId'])||
    !equal(r.receipt.claim,c)||!['PASS','FAIL'].includes(r.receipt.outcome)||!id(r.receipt.receiptId)))fail('IAM_DEPLOY_STATUS_UNKNOWN');
  return r;
 }
 async function finish({claim:c,outcome,receiptId}){
  check(c,c?.operationId,c?.binding?.slice(7));
  if(!['PASS','FAIL'].includes(outcome)||!id(receiptId))fail('IAM_DEPLOY_SETTLEMENT_REQUIRED');
  const expected={claim:c,outcome,receiptId};
  let r;
  try{r=await invoke('gas7.effectFinish',expected);}catch{
   const observed=await status({operationId:c.operationId,commitSha:c.binding.slice(7)});
   if(observed.state!=='SETTLED')fail('IAM_DEPLOY_SETTLEMENT_UNKNOWN');
   r=observed.receipt;
  }
  if(!equal(r,expected))fail('IAM_DEPLOY_SETTLEMENT_UNKNOWN');
  return r;
 }
 return Object.freeze({claim,status,finish});
}
