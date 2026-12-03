import {fields} from '../core/capsule_meta_v2.mjs';
import {identifier} from '../core/package_manifest.mjs';
import {fail} from '../core/security.mjs';
import {dayMs,emailTag,first,iso,limit,nowMs,operationKey,origin,replay,saveReceipt} from './admin_facts.mjs';

const publicRoles=['CLIENT','EDITOR','ADMIN'];
const issuer=repository=>repository.googleAudience?'https://accounts.google.com':'urn:alchemist:synthetic-idp';
const approvedOwner=(repository,row)=>repository.googleAudience ? repository.ownerSubjects.has(row.subject)
 : repository.syntheticOwner ? row.subject===repository.syntheticOwner : row.role==='OWNER';
const effectiveRole=(repository,row)=>approvedOwner(repository,row)?'OWNER':row.role==='OWNER'?'CLIENT':row.role;
const accountResult=(repository,row)=>{
 const role=effectiveRole(repository,row);
 return {accountId:row.uid,role,roleVersion:Number(row.role_version),
  canManageSubordinateRoles:role==='ADMIN'&&row.can_manage_subordinate_roles};
};
const accountQuery=`SELECT a.uid,a.role,a.role_version,a.can_manage_subordinate_roles,i.subject
 FROM p22_stage26.authority a JOIN p22_stage26.identities i USING(uid)`;

export class AdminIam {
 constructor(repository) {this.repository=repository;}

 async lookup(db,actor,q) {
  if(!fields(q,'by','value') || !['accountId','installationId','verifiedEmail'].includes(q.by) ||
     (q.by!=='verifiedEmail'&&!identifier(q.value))) fail('IAM_LOOKUP_INVALID',422);
  if(q.by==='verifiedEmail' && !this.repository.iamLookupKey) fail('IAM_EMAIL_LOOKUP_UNAVAILABLE',503);
  const match=q.by==='verifiedEmail'?emailTag(this.repository.iamLookupKey,q.value):q.value;
  if(!match) fail('IAM_LOOKUP_INVALID',422);
  await limit(db,actor.uid,'iam-lookup',nowMs(this.repository),24,60000);
  const filter=q.by==='installationId'?'JOIN p22_stage26.installations x USING(uid) WHERE x.iid=$1'
   :q.by==='verifiedEmail'?'JOIN p22_stage26.admin_accounts x USING(uid) WHERE x.verified_email_tag=$1'
   :'WHERE a.uid=$1';
  const rows=(await db.query(accountQuery+' '+filter+' AND i.issuer=$2 LIMIT 2',
   [match,issuer(this.repository)])).rows;
  if(rows.length!==1) return {source:origin,account:null};
  const row=rows[0];
  const installations=(await db.query(`SELECT i.iid AS "installationId",COALESCE(s.blocked,false) AS blocked,
   COALESCE(s.generation,0) AS generation FROM p22_stage26.installations i
   LEFT JOIN p22_stage26.installation_security s USING(iid)
   WHERE i.uid=$1 AND ($2::text IS NULL OR i.iid=$2) ORDER BY i.iid LIMIT 21`,
  [row.uid,q.by==='installationId'?match:null])).rows.map(row=>({...row,generation:Number(row.generation)}));
  return {source:origin,account:accountResult(this.repository,row),
   installations:installations.slice(0,20),installationsTruncated:installations.length>20};
 }

 async setRole(db,actor,q) {
  if(!fields(q,'requestId','accountId','expectedRoleVersion','role','canManageSubordinateRoles') ||
    !identifier(q.requestId) || !identifier(q.accountId) || !Number.isSafeInteger(q.expectedRoleVersion) ||
    q.expectedRoleVersion<1 || !publicRoles.includes(q.role) || typeof q.canManageSubordinateRoles!=='boolean' ||
    q.canManageSubordinateRoles&&q.role!=='ADMIN') fail('IAM_ROLE_INVALID',422);
  const owner=actor.role==='OWNER';
  if(!owner && (actor.role!=='ADMIN' || !actor.canManageSubordinateRoles || q.canManageSubordinateRoles)) fail('IAM_ROLE_DENIED',403);
  if(actor.uid===q.accountId) fail('IAM_SELF_CHANGE_DENIED',403);
  const key=operationKey('iam-role',actor,q.requestId);
  const target=await first(db,accountQuery+' WHERE a.uid=$1 AND i.issuer=$2 FOR UPDATE OF a',
   [q.accountId,issuer(this.repository)]);
  if(!target) fail('IAM_ACCOUNT_NOT_FOUND',404);
  if(target.role==='OWNER' || approvedOwner(this.repository,target) ||
    (!owner && target.can_manage_subordinate_roles)) fail('IAM_TARGET_PROTECTED',403);
  const old=await replay(db,key,q);
  if(old) return old;
  const before=accountResult(this.repository,target);
  if(before.roleVersion!==q.expectedRoleVersion) fail('IAM_ROLE_VERSION_CHANGED',409);
  await limit(db,actor.uid,'iam-role',nowMs(this.repository),12,60000);
  const changed=before.role!==q.role || before.canManageSubordinateRoles!==q.canManageSubordinateRoles;
  const version=before.roleVersion+(changed?1:0);
  if(changed) await db.query(`UPDATE p22_stage26.authority SET role=$2,role_version=$3,
    can_manage_subordinate_roles=$4 WHERE uid=$1`,[q.accountId,q.role,version,q.canManageSubordinateRoles]);
  return saveReceipt(db,key,q,{requestId:q.requestId,changed,previous:before,
   account:{accountId:q.accountId,role:q.role,roleVersion:version,canManageSubordinateRoles:q.canManageSubordinateRoles},
   actorAccountId:actor.uid,observedAt:iso(nowMs(this.repository))});
 }

 async #rollup(db,now,refresh) {
  const basis=issuer(this.repository);
  const cached=await first(db,'SELECT * FROM p22_stage26.admin_account_rollups WHERE issuer=$1',[basis]);
  if(cached&&!refresh&&!cached.dirty&&now-Number(cached.as_of)<dayMs) return cached;
  const row=await first(db,`SELECT
   (SELECT count(*)::int FROM p22_stage26.identities WHERE issuer=$1) AS accounts,
   count(*) FILTER(WHERE f.registered_ms>$2::bigint-86400000)::int AS new24h,
   count(*) FILTER(WHERE f.registered_ms>$2::bigint-172800000)::int AS new48h,
   count(*)::int AS new7d
   FROM p22_stage26.admin_accounts f JOIN p22_stage26.identities i USING(uid)
   WHERE i.issuer=$1 AND f.registered_ms>$2::bigint-604800000 AND f.registered_ms<=$2`,[basis,now]);
  await db.query(`INSERT INTO p22_stage26.admin_account_rollups VALUES($1,$2,false,$3,$4,$5,$6)
   ON CONFLICT(issuer) DO UPDATE SET as_of=excluded.as_of,dirty=false,accounts=excluded.accounts,
    new24h=excluded.new24h,new48h=excluded.new48h,new7d=excluded.new7d`,
  [basis,now,row.accounts,row.new24h,row.new48h,row.new7d]);
  return {...row,as_of:now};
 }

 async counts(db,now,coverage,{details=false,refresh=false}={}) {
  const basis=issuer(this.repository);
  const row=await this.#rollup(db,now,refresh);
  const ownerSubjects=this.repository.googleAudience?[...this.repository.ownerSubjects]:
   this.repository.syntheticOwner?[this.repository.syntheticOwner]:null;
  const owners=await first(db,`SELECT count(*) FILTER(WHERE i.subject=ANY($2::text[]))::int AS configured,
   count(*) FILTER(WHERE a.role='OWNER' AND NOT(i.subject=ANY($2::text[])))::int AS unexpected
   FROM p22_stage26.identities i JOIN p22_stage26.authority a USING(uid) WHERE i.issuer=$1`,
   [basis,ownerSubjects??[]]);
  const asOf=Number(row.as_of);
  const covered=(n,days)=>coverage<=asOf-days*dayMs?n:null;
  const result={accountsObservedAt:iso(asOf),registeredAccounts:row.accounts,newAccounts24h:covered(row.new24h,1),
   newAccounts48h:covered(row.new48h,2),newAccounts7d:covered(row.new7d,7),
   unauthorizedOwnerRows:ownerSubjects===null?null:owners.unexpected,
   ownerComposition:ownerSubjects===null?null:{configured:ownerSubjects.length,registered:owners.configured}};
  if(!details) return result;
  const roles=(await db.query(`SELECT a.role, a.can_manage_subordinate_roles AS lead,count(*)::int AS n
   FROM p22_stage26.authority a JOIN p22_stage26.identities i USING(uid)
   WHERE i.issuer=$1 AND NOT(i.subject=ANY($2::text[])) GROUP BY a.role, lead`,[basis,ownerSubjects??[]])).rows;
  return {...result,roles:roles.map(({role,lead,n})=>({role:role==='OWNER'&&ownerSubjects!==null?'UNAUTHORIZED_OWNER_ROW':role,
   lead:role==='ADMIN'&&lead,count:n}))};
 }
}
