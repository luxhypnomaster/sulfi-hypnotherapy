import {randomUUID} from 'node:crypto';
import {digest} from '../../core/contracts.mjs';
import {saveReceipt} from '../../adapters/admin_facts.mjs';
import {readSpecialRoleSnapshot,proveUnchangedSpecialScope} from './special_role_sql.mjs';
import {specialRolesDigest,normalizeSpecialRoles} from './special_role_register.mjs';

// Internal composition for the existing R1 SQL writers. No runtime activation.
// SQL edits are uncommitted under the global revision lock until PENDING is
// durably published. A separate exact receipt is committed in the same SQL
// transaction. All exposed privileged operations must use assertCurrent under
// that lock; PENDING is a deny, including after SQL commit and before READY.
const receiptKey=id=>'iam-role-register:'+id;
const err=code=>{throw Error(code)};
const sameRoles=(a,b)=>JSON.stringify(a.roles)===JSON.stringify(b.roles);
function body(p){return {operationId:p.operationId,actionDigest:p.actionDigest,pendingDigest:p.pendingDigest,snapshot:normalizeSpecialRoles(p.snapshot)}}
export function createSpecialRolePublication({repository,register,policy,authorizeUse}){
 if(typeof repository?.transaction!=='function'||typeof register?.prepareLocked!=='function'||
  typeof register?.finishLocked!=='function'||typeof register?.assertReadyLocked!=='function'||
  typeof register?.refreshLocked!=='function'||typeof authorizeUse!=='function')err('REGISTER_PUBLICATION_CONFIG');
 const projection=c=>readSpecialRoleSnapshot(c,policy);
 const proof=c=>(a,b)=>proveUnchangedSpecialScope(c,a,b);
 async function readReceipt(c,q){
  const key=receiptKey(q.operationId);
  const row=(await c.query('SELECT fingerprint,payload FROM p22_stage26.receipts WHERE key=$1',[key])).rows[0];
  if(!row)return null;
  const p=row.payload,v=body(p);
  if(p.receiptId!==key||p.source!=='authoritative-sql'||row.fingerprint!==digest(v)||v.operationId!==q.operationId||
   (q.actionDigest!==undefined&&v.actionDigest!==q.actionDigest)||(q.pendingDigest!==undefined&&v.pendingDigest!==q.pendingDigest))err('REGISTER_RECEIPT_INVALID');
  return v;
 }
 async function assertCurrent(c,claims){
  const local=await projection(c);
  const ready=await register.assertReadyLocked({local,proveUnchanged:proof(c)});
  if(await authorizeUse({client:c,claims,registerDigest:ready.digest,local})!==true)err('REGISTER_USE_DENIED');
  return {local,ready};
 }
 async function complete(operationId){
  return repository.transaction(async c=>{
   const local=await projection(c);
   return register.finishLocked({operationId,local,readReceipt:q=>readReceipt(c,q),proveUnchanged:proof(c)});
  });
 }
 async function mutate(claims,action,perform){
  if(!['ROLE_SET','TRUST_SET'].includes(action?.operation)||typeof perform!=='function')err('REGISTER_ACTION');
  const operationId=randomUUID(),actionDigest=digest(['MVP-P1',claims.sub,claims.iid,action]);
  const outcome=await repository.transaction(async c=>{
   const {local:before,ready}=await assertCurrent(c,claims);
   // Reuse actual existing authorization, step-up, role hierarchy, SQL
   // mutation and revision event. Any failure rolls the entire transaction back.
   const result=await perform(c);
   const after=await projection(c);
   if(specialRolesDigest(before)===specialRolesDigest(after))return {result,pending:false};
   if(BigInt(after.revision)!==BigInt(before.revision)+1n)err('REGISTER_MUTATION_REVISION');
   const scoped=action.operation==='ROLE_SET'||action.request.scope==='USER';
   if(!scoped){
    if(!sameRoles(before,after)||!await proof(c)(before.revision,after.revision))err('REGISTER_UNCLASSIFIED_MUTATION');
    return {result,pending:false};
   }
   const audit=(await c.query('SELECT event_type,actor_uid,subject_uid FROM p22_stage26.iam_security_events WHERE security_revision=$1',[after.revision])).rows[0];
   const expected=action.operation==='ROLE_SET'?'ROLE_CHANGED':'USER_'+action.request.action;
   const target=action.operation==='ROLE_SET'?action.request.accountId:action.request.uid;
   if(!audit||audit.event_type!==expected||audit.actor_uid!==claims.sub||audit.subject_uid!==target)err('REGISTER_MUTATION_EVIDENCE');
   const ticket=await register.prepareLocked({operationId,actionDigest,next:after,local:before,
    proveUnchanged:proof(c),expectedDigest:ready.digest});
   const payload=body({operationId,actionDigest,pendingDigest:ticket.pendingDigest,snapshot:after});
   await saveReceipt(c,receiptKey(operationId),payload,payload);
   return {result,pending:true};
  });
  // Do not return an admin success until exact READY readback. A failure
  // here is ambiguous, not permission to repeat the SQL mutation. Recovery
  // reads the existing receipt and never invokes perform again.
  if(outcome.pending)await complete(operationId);
  return outcome.result;
 }
 async function refresh(){
  return repository.transaction(async c=>register.refreshLocked({local:await projection(c),proveUnchanged:proof(c)}));
 }
 return {assertCurrent,mutate,reconcilePending:complete,refresh};
}
