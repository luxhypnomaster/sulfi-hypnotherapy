import {lockSecurityRevision} from './security_revision.mjs';
import {normalizeSpecialRoles,specialRolesDigest} from './special_role_register.mjs';

// Existing R1 SQL projection; only the special-role subset, no OWNER grants
// (independent configured owner root), credentials, session or device data.
export async function readSpecialRoleSnapshot(c,policy){
 return projectSpecialRoles(c,await lockSecurityRevision(c),policy);
}
async function projectSpecialRoles(c,revision,{ownerSubjects,issuer='https://accounts.google.com'}){
 if(!Array.isArray(ownerSubjects)||!ownerSubjects.length||ownerSubjects.some(s=>typeof s!=='string'||!s))throw Error('REGISTER_OWNER_ROOT');
 const rows=(await c.query("SELECT a.uid,i.issuer,i.subject,a.role,a.role_version,a.can_manage_subordinate_roles,COALESCE(u.blocked,false) AS blocked FROM p22_stage26.authority a JOIN p22_stage26.identities i USING(uid) LEFT JOIN p22_stage26.iam_user_security u USING(uid) WHERE a.role IN ('OWNER','ADMIN','EDITOR') ORDER BY a.uid")).rows;
 const roles=[];
 for(const r of rows){
  if(r.issuer!==issuer)throw Error('REGISTER_UNEXPECTED_ISSUER');
  if(ownerSubjects.includes(r.subject))continue;
  if(r.role==='OWNER')throw Error('REGISTER_UNEXPECTED_OWNER');
  roles.push({uid:r.uid,issuer:r.issuer,subject:r.subject,role:r.role,lead:r.can_manage_subordinate_roles,roleVersion:String(r.role_version),blocked:r.blocked});
 }
 return normalizeSpecialRoles({revision,roles});
}

// Deliberately only plan validation inside a quarantined target, not an opening
// endpoint. The original archive projection is verified BEFORE base quarantine
// demotes roles. Do not compare it to already-demoted SQL. Missing canonical
// identities require full security restore first; never synthesize identities.
// Apply/open belongs to the R1 full-security reconciliation transaction (P2).
export async function validateQuarantinedRolePlan(c,plan,{ownerSubjects,issuer='https://accounts.google.com'}){
 if(!plan||plan.status!=='SCOPED_PLAN_NOT_AUTHORIZED'||!Array.isArray(ownerSubjects)||!ownerSubjects.length)throw Error('REGISTER_RESTORE_PLAN');
 const rows=(await c.query("SELECT revision,recovery_status FROM p22_stage26.iam_security_state WHERE scope='global' FOR UPDATE")).rows;
 if(rows.length!==1||rows[0].recovery_status!=='QUARANTINED'||String(rows[0].revision)!==plan.archivedRevision)throw Error('REGISTER_RESTORE_CLOSED');
 const snapshot=normalizeSpecialRoles(plan.snapshot);
 if(snapshot.revision!==plan.currentRevision)throw Error('REGISTER_RESTORE_PLAN');
 for(const r of snapshot.roles){
  if(r.issuer!==issuer||ownerSubjects.includes(r.subject))throw Error('REGISTER_RESTORE_IDENTITY');
  const matches=(await c.query('SELECT i.uid,i.issuer,i.subject FROM p22_stage26.identities i JOIN p22_stage26.authority a USING(uid) WHERE i.uid=$1',[r.uid])).rows;
  if(matches.length!==1||matches[0].issuer!==r.issuer||matches[0].subject!==r.subject)throw Error('REGISTER_RESTORE_IDENTITY');
 }
 return {status:'SCOPED_PLAN_VALIDATED_QUARANTINED',archivedRevision:plan.archivedRevision,currentRevision:plan.currentRevision,registerDigest:plan.registerDigest,roles:snapshot.roles};
}


// Non-role security revisions may advance during ordinary enrolment/logout.
// Require exact contiguous audit coverage; no role/user-block or unknown event
// can be smuggled through as an innocuous revision-only refresh.
const nonRoleEvents=['INSTALLATION_REGISTERED','INSTALLATION_LINKED','LINK_LOGOUT','LINK_BLOCK','LINK_UNBLOCK','INSTALLATION_BLOCK','INSTALLATION_UNBLOCK'];
export async function proveUnchangedSpecialScope(c,from,to){
 if(!/^(0|[1-9][0-9]{0,18})$/.test(from)||!/^(0|[1-9][0-9]{0,18})$/.test(to))return false;
 const a=BigInt(from),b=BigInt(to);
 if(b<=a)return false;
 const r=(await c.query("SELECT count(*)::text AS n, count(*) FILTER(WHERE event_type=ANY($3::text[]))::text AS allowed FROM p22_stage26.iam_security_events WHERE security_revision>$1::bigint AND security_revision<=$2::bigint",[from,to,nonRoleEvents])).rows[0];
 return !!r&&BigInt(r.n)===b-a&&r.n===r.allowed;
}

// Controlled application of only the scoped roles. Called on an isolated
// QUARANTINED target; full-security verifier is independently supplied by R1.
// Does not alter global security revision, sessions, trust links or blocks.
export async function reconcileQuarantinedSpecialRoles({repository,register,archiveRef,policy,verifyFullRecovery}){
 if(typeof repository?.transaction!=='function'||typeof register?.planRestore!=='function'||
  typeof verifyFullRecovery!=='function')throw Error('REGISTER_RESTORE_CONFIG');
 return repository.transaction(async c=>{
  const plan=await register.planRestore(archiveRef);
  const validated=await validateQuarantinedRolePlan(c,plan,policy);
  const proof=await verifyFullRecovery({client:c,plan});
  if(!proof||proof.registerDigest!==plan.registerDigest||proof.currentRevision!==plan.currentRevision||
   !Array.isArray(proof.deniedUids)||proof.deniedUids.some(v=>typeof v!=='string'))throw Error('REGISTER_FULL_RECOVERY_REQUIRED');
  const deny=new Set(proof.deniedUids),desired=new Map(validated.roles.map(r=>[r.uid,r]));
  const rows=(await c.query("SELECT a.uid,a.role,a.role_version,a.can_manage_subordinate_roles,i.issuer,i.subject,COALESCE(u.blocked,false) AS blocked FROM p22_stage26.authority a JOIN p22_stage26.identities i USING(uid) LEFT JOIN p22_stage26.iam_user_security u USING(uid) WHERE a.role IN ('OWNER','ADMIN','EDITOR') OR a.uid=ANY($1::text[]) ORDER BY a.uid FOR UPDATE OF a",[[...desired.keys()]])).rows;
  let changed=0,denied=0;
  for(const row of rows){
   if(row.issuer!==(policy.issuer??'https://accounts.google.com'))throw Error('REGISTER_RESTORE_IDENTITY');
   if(policy.ownerSubjects.includes(row.subject))continue;
   if(row.role==='OWNER')throw Error('REGISTER_UNEXPECTED_OWNER');
   const target=desired.get(row.uid);
   const blocked=!!target&&(row.blocked||target.blocked||deny.has(row.uid));
   if(blocked)denied++;
   const role=target&&!blocked?target.role:'CLIENT',lead=target&&!blocked?target.lead:false;
   // Base quarantine may already have incremented roleVersion. Never rewind.
   const floor=BigInt(target?.roleVersion??'1'),local=BigInt(row.role_version);
   const different=role!==row.role||lead!==row.can_manage_subordinate_roles;
   const version=(local>floor?local:floor)+(different?1n:0n);
   if(version>9223372036854775807n)throw Error('REGISTER_REVISION_LIMIT');
   if(different||version!==local){
    await c.query('UPDATE p22_stage26.authority SET role=$2,can_manage_subordinate_roles=$3,role_version=$4 WHERE uid=$1',[row.uid,role,lead,String(version)]);changed++;
   }
  }
  // Current external state must still match. No opening, even on success.
  const after=await register.planRestore(archiveRef);
  if(after.registerDigest!==plan.registerDigest)throw Error('REGISTER_CURRENT_CHANGED');
  return {status:'SCOPED_ROLES_RECONCILED_QUARANTINED',archivedRevision:plan.archivedRevision,
   currentRevision:plan.currentRevision,registerDigest:plan.registerDigest,changed,denied};
 });
}


// Same consistent archive capture/readback transaction, BEFORE quarantine.
// Archived evidence is never current authority.
export async function captureR1RoleArchiveEvidence(c,{scope,epoch,...policy}){
 if(!/^[A-Za-z0-9_-]{1,128}$/.test(scope??'')||!/^[A-Za-z0-9_-]{1,128}$/.test(epoch??''))throw Error('REGISTER_ARCHIVE_SCOPE');
 const isolation=(await c.query('SHOW transaction_isolation')).rows[0]?.transaction_isolation;
 if(!['repeatable read','serializable'].includes(isolation))throw Error('REGISTER_ARCHIVE_SNAPSHOT_REQUIRED');
 const state=(await c.query("SELECT revision,recovery_status FROM p22_stage26.iam_security_state WHERE scope='global'")).rows;
 if(state.length!==1||state[0].recovery_status!=='READY')throw Error('REGISTER_ARCHIVE_NOT_READY');
 const projection=await projectSpecialRoles(c,String(state[0].revision),policy);
 return {scope,epoch,revision:projection.revision,snapshotDigest:specialRolesDigest(projection)};
}
