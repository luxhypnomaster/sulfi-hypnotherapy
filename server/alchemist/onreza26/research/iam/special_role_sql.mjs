import {lockSecurityRevision} from './security_revision.mjs';
import {normalizeSpecialRoles} from './special_role_register.mjs';

// Existing R1 SQL projection; only the special-role subset, no OWNER grants
// (independent configured owner root), credentials, session or device data.
export async function readSpecialRoleSnapshot(c,{ownerSubjects,issuer='https://accounts.google.com'}){
 if(!Array.isArray(ownerSubjects)||!ownerSubjects.length||ownerSubjects.some(s=>typeof s!=='string'||!s))throw Error('REGISTER_OWNER_ROOT');
 const revision=await lockSecurityRevision(c);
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
