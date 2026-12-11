import {createHash,sign,verify} from 'node:crypto';

// MVP-P1: scoped role register, NOT full R1 authority, NOT a permission issuer.
// No network defaults, implicit bootstrap, abort or opening of restored IAM.
const err=code=>{throw Error(code)};
const exact=(v,k)=>v&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===k.length&&k.every(x=>Object.hasOwn(v,x));
const id=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const rev=v=>typeof v==='string'&&/^(0|[1-9][0-9]{0,18})$/.test(v)&&BigInt(v)<=9223372036854775807n;
const plus=v=>{const n=String(BigInt(v)+1n);if(!rev(n))err('REGISTER_REVISION_LIMIT');return n};
const text=v=>typeof v==='string'&&v.length>0&&v.length<=256&&!/[\u0000-\u001f\u007f]/.test(v);
const stamp=v=>Number.isSafeInteger(v)&&v>=0;
const canonical=v=>JSON.stringify(v);
const digest=v=>createHash('sha256').update(canonical(v),'utf8').digest('hex');
const bounded=v=>{if(Buffer.byteLength(canonical(v),'utf8')>131072)err('REGISTER_SIZE');return v};
export function normalizeSpecialRoles(s){
 if(!exact(s,['revision','roles'])||!rev(s.revision)||!Array.isArray(s.roles)||s.roles.length>256)err('REGISTER_SNAPSHOT');
 const ids=new Set(),principals=new Set();
 const roles=s.roles.map(r=>{
  if(!exact(r,['uid','issuer','subject','role','lead','roleVersion','blocked'])||!id(r.uid)||!text(r.issuer)||!text(r.subject)||
   !['ADMIN','EDITOR'].includes(r.role)||typeof r.lead!=='boolean'||(r.lead&&r.role!=='ADMIN')||
   !rev(r.roleVersion)||r.roleVersion==='0'||typeof r.blocked!=='boolean')err('REGISTER_ROLE');
  const principal=canonical([r.issuer,r.subject]);
  if(ids.has(r.uid)||principals.has(principal))err('REGISTER_DUPLICATE');
  ids.add(r.uid);principals.add(principal);
  return {uid:r.uid,issuer:r.issuer,subject:r.subject,role:r.role,lead:r.lead,roleVersion:r.roleVersion,blocked:r.blocked};
 }).sort((a,b)=>a.uid<b.uid?-1:a.uid>b.uid?1:0);
 return bounded({revision:s.revision,roles});
}
export const specialRolesDigest=s=>digest(normalizeSpecialRoles(s));
function normalizeRecord(r){
 if(!exact(r,['version','scope','epoch','sequence','previous','phase','snapshot','intent','publishedAt'])||
  r.version!==1||!id(r.scope)||!id(r.epoch)||!rev(r.sequence)||!hash(r.previous)||
  !['READY','PENDING'].includes(r.phase)||!stamp(r.publishedAt))err('REGISTER_RECORD');
 const snapshot=normalizeSpecialRoles(r.snapshot);
 let intent=null;
 if(r.phase==='PENDING'){
  if(!exact(r.intent,['operationId','actionDigest','next'])||!id(r.intent.operationId)||!hash(r.intent.actionDigest))err('REGISTER_INTENT');
  const next=normalizeSpecialRoles(r.intent.next);
  if(next.revision!==plus(snapshot.revision))err('REGISTER_NEXT_REVISION');
  intent={operationId:r.intent.operationId,actionDigest:r.intent.actionDigest,next};
 }else if(r.intent!==null)err('REGISTER_INTENT');
 return bounded({version:1,scope:r.scope,epoch:r.epoch,sequence:r.sequence,previous:r.previous,phase:r.phase,snapshot,intent,publishedAt:r.publishedAt});
}
const message=r=>Buffer.from(canonical(['ALCHEMIC-MVP-P1',normalizeRecord(r)]),'utf8');
export function signRoleRecord(record,privateKey){
 const normalized=normalizeRecord(record);
 if(privateKey?.asymmetricKeyType!=='ed25519')err('REGISTER_KEY');
 return {record:normalized,signature:sign(null,message(normalized),privateKey).toString('base64url')};
}
export function verifyRoleRecord(envelope,{scope,epoch,publicKey}){
 if(!exact(envelope,['record','signature'])||typeof envelope.signature!=='string'||!/^[A-Za-z0-9_-]{86}$/.test(envelope.signature)||
  publicKey?.asymmetricKeyType!=='ed25519')err('REGISTER_SIGNATURE');
 const r=normalizeRecord(envelope.record);
 const bytes=Buffer.from(envelope.signature,'base64url');
 if(bytes.length!==64||bytes.toString('base64url')!==envelope.signature||r.scope!==scope||r.epoch!==epoch||
  !verify(null,message(r),publicKey,bytes))err('REGISTER_SIGNATURE');
 return {record:r,signature:envelope.signature,digest:digest({record:r,signature:envelope.signature})};
}
export function createSpecialRoleRegister({scope,epoch,publicKey,signRecord,store,verifyCurrent,authorizePrepare,readSql,readCommitted,readArchive,clock=()=>Date.now()}){
 if(!id(scope)||!id(epoch)||publicKey?.asymmetricKeyType!=='ed25519'||
  [signRecord,store?.read,store?.cas,verifyCurrent,authorizePrepare,readSql,readCommitted,readArchive,clock].some(f=>typeof f!=='function'))err('REGISTER_CONFIG');
 const cfg={scope,epoch,publicKey};
 async function current(){
  const raw=await store.read();
  if(!raw||!text(raw.revisionId))err('REGISTER_CURRENT_UNKNOWN');
  const verified=verifyRoleRecord(raw.envelope,cfg);
  // Trusted independently current observation; a provider revision/signature alone
  // is NOT a monotonic floor. Production custody/current-proof port remains open.
  if(await verifyCurrent({digest:verified.digest,sequence:verified.record.sequence,epoch,scope,revisionId:raw.revisionId})!==true)err('REGISTER_CURRENT_UNKNOWN');
  return {...verified,revisionId:raw.revisionId};
 }
 async function publish(old,phase,snapshot,intent){
  const at=clock();
  if(!stamp(at)||at<old.record.publishedAt)err('REGISTER_CLOCK');
  const record=normalizeRecord({version:1,scope,epoch,sequence:plus(old.record.sequence),previous:old.digest,phase,snapshot,intent,publishedAt:at});
  const envelope=await signRecord(record);
  const next=verifyRoleRecord(envelope,cfg);
  if(canonical(next.record)!==canonical(record))err('REGISTER_SIGNER_MISMATCH');
  // No automatic retry on exception, timeout, conflict or lost acknowledgement.
  if(await store.cas(old.revisionId,old.digest,envelope)!==true)err('REGISTER_WRITE_UNKNOWN');
  const after=await current();
  if(after.digest!==next.digest)err('REGISTER_READBACK_UNKNOWN');
  return after;
 }
 // Locked variants are internal server ports. The supplied snapshots and
 // proof functions MUST come from the SAME authoritative SQL transaction.
 // A higher global revision is not a newer role grant by itself.
 async function matches(base,local,proveUnchanged){
  local=normalizeSpecialRoles(local);
  if(specialRolesDigest(base)===specialRolesDigest(local))return true;
  return BigInt(local.revision)>BigInt(base.revision)&&canonical(base.roles)===canonical(local.roles)&&
   typeof proveUnchanged==='function'&&await proveUnchanged(base.revision,local.revision)===true;
 }
 async function assertReadyLocked({local,proveUnchanged}){
  const old=await current();
  if(old.record.phase!=='READY')err('REGISTER_PENDING');
  if(!await matches(old.record.snapshot,local,proveUnchanged))err('REGISTER_SQL_DIVERGENT');
  return {digest:old.digest,revision:old.record.snapshot.revision};
 }
 async function prepareLocked({operationId,actionDigest,next,local,proveUnchanged,expectedDigest}){
  if(!id(operationId)||!hash(actionDigest))err('REGISTER_INTENT');
  next=normalizeSpecialRoles(next);local=normalizeSpecialRoles(local);
  const old=await current();
  if(old.record.phase!=='READY')err('REGISTER_PENDING');
  if(expectedDigest!==undefined&&old.digest!==expectedDigest)err('REGISTER_CURRENT_CHANGED');
  if(!await matches(old.record.snapshot,local,proveUnchanged))err('REGISTER_SQL_DIVERGENT');
  if(next.revision!==plus(local.revision))err('REGISTER_NEXT_REVISION');
  const intent={operationId,actionDigest,next};
  if(await authorizePrepare({scope,epoch,previous:old.digest,local,intent})!==true)err('REGISTER_DENIED');
  const pending=await publish(old,'PENDING',local,intent);
  return {status:'PREPARED_NOT_AUTHORIZED',operationId,pendingDigest:pending.digest,revision:next.revision};
 }
 async function prepare({operationId,actionDigest,next}){
  return prepareLocked({operationId,actionDigest,next,local:await readSql()});
 }
 async function finishLocked({operationId,local,readReceipt,proveUnchanged}){
  if(operationId!==undefined&&!id(operationId))err('REGISTER_INTENT');
  local=normalizeSpecialRoles(local);
  const old=await current(),r=old.record;
  if(r.phase==='READY'){
   if(operationId===undefined){
    if(!await matches(r.snapshot,local,proveUnchanged))err('REGISTER_SQL_DIVERGENT');
    return {status:'READY_OBSERVED',revision:r.snapshot.revision,digest:old.digest};
   }
   // Lost finish ACK: exact immediate successor only; never infer completion
   // of an arbitrary operation merely from a newer READY.
   const proof=await readReceipt({scope,epoch,operationId});
   if(!proof||proof.operationId!==operationId||proof.pendingDigest!==r.previous||
    !await matches(normalizeSpecialRoles(proof.snapshot),r.snapshot,proveUnchanged)||
    !await matches(r.snapshot,local,proveUnchanged))err('REGISTER_PENDING_REQUIRED');
   return {status:'PUBLISHED',revision:r.snapshot.revision,digest:old.digest};
  }
  if(operationId!==undefined&&r.intent.operationId!==operationId)err('REGISTER_PENDING_REQUIRED');
  const op=r.intent.operationId;
  const proof=await readReceipt({scope,epoch,operationId:op,actionDigest:r.intent.actionDigest,pendingDigest:old.digest});
  if(!proof||proof.operationId!==op||proof.actionDigest!==r.intent.actionDigest||
    proof.pendingDigest!==old.digest||specialRolesDigest(proof.snapshot)!==specialRolesDigest(r.intent.next))err('REGISTER_COMMIT_UNPROVEN');
  if(!await matches(r.intent.next,local,proveUnchanged))err('REGISTER_SQL_DIVERGENT');
  const ready=await publish(old,'READY',local,null);
  return {status:'PUBLISHED',revision:local.revision,digest:ready.digest};
 }
 async function finish(operationId){
  if(!id(operationId))err('REGISTER_INTENT');
  return finishLocked({operationId,local:await readSql(),readReceipt:readCommitted});
 }
 async function refreshLocked({local,proveUnchanged}){
  const old=await current();
  if(old.record.phase!=='READY')err('REGISTER_PENDING');
  local=normalizeSpecialRoles(local);
  if(!await matches(old.record.snapshot,local,proveUnchanged))err('REGISTER_SQL_DIVERGENT');
  const ready=await publish(old,'READY',local,null);
  return {status:'PUBLISHED',revision:local.revision,digest:ready.digest};
 }
 async function refresh(){return refreshLocked({local:await readSql()});}
 async function planRestore(archiveRef){
  if(!id(archiveRef))err('REGISTER_ARCHIVE');
  const now=await current();
  if(now.record.phase!=='READY')err('REGISTER_PENDING');
  // Archived digest must describe the pre-quarantine projection and be
  // independently verified against the immutable backup receipt.
  const archive=await readArchive(archiveRef);
  if(!archive||archive.scope!==scope||archive.epoch!==epoch||!rev(archive.revision)||!hash(archive.snapshotDigest))err('REGISTER_ARCHIVE');
  const latest=now.record.snapshot,a=BigInt(archive.revision),b=BigInt(latest.revision);
  if(a>b)err('REGISTER_ARCHIVE_AHEAD');
  if(a===b&&archive.snapshotDigest!==specialRolesDigest(latest))err('REGISTER_SAME_REVISION_CONFLICT');
  return {status:'SCOPED_PLAN_NOT_AUTHORIZED',archiveRef,archivedRevision:archive.revision,
   currentRevision:latest.revision,registerDigest:now.digest,sequence:now.record.sequence,snapshot:latest};
 }
 return {prepare,finish,refresh,planRestore,assertReadyLocked,prepareLocked,finishLocked,refreshLocked};
}
