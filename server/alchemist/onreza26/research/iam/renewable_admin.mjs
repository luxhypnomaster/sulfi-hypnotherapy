import {AdminIam} from '../../adapters/admin_iam.mjs';
import {limit,operationKey,replay} from '../../adapters/admin_facts.mjs';
import {fail} from '../../core/security.mjs';
import {TrustControl} from './trust_control.mjs';
import {appendSecurityMutation,lockSecurityRevision} from './security_revision.mjs';
const id=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
const S='p22_stage26.';
const deny=()=>fail('IAM_SECURITY_DENIED',403);
const exact=(q,keys)=>q&&typeof q==='object'&&!Array.isArray(q)&&
 Object.keys(q).length===keys.length&&keys.every(k=>Object.hasOwn(q,k));
function validRole(q){
 return exact(q,['requestId','accountId','expectedRoleVersion','role','canManageSubordinateRoles'])&&
 id(q.requestId)&&id(q.accountId)&&Number.isSafeInteger(q.expectedRoleVersion)&&q.expectedRoleVersion>=1&&
 ['CLIENT','EDITOR','ADMIN'].includes(q.role)&&typeof q.canManageSubordinateRoles==='boolean'&&
 (!q.canManageSubordinateRoles||q.role==='ADMIN');
}
function validTrust(q){
 if(!q||!['BLOCK','UNBLOCK'].includes(q.action)||!['USER','LINK','INSTALLATION'].includes(q.scope)||
    typeof q.expectedVersion!=='string'||!/^[1-9][0-9]{0,18}$/.test(q.expectedVersion))return false;
 const keys=['scope','action','expectedVersion',...(q.scope==='USER'?['uid']:q.scope==='INSTALLATION'?['iid']:['uid','iid'])];
 return exact(q,keys)&&(!keys.includes('uid')||id(q.uid))&&(!keys.includes('iid')||id(q.iid));
}
function actionOf(kind,q){
 if(kind==='ROLE_SET'?!validRole(q):kind==='TRUST_SET'?!validTrust(q):true)fail('IAM_REQUEST_INVALID',422);
 return {operation:kind,request:q};
}
// Only a narrow administration surface. Reuse existing role hierarchy and
// idempotency receipts; never expose old installation-owner based SQL.
export class RenewableAdmin {
 constructor(repository,{catalog,stepUp,ownerSubjects,googleAudience,rolePublication=null,clock=()=>Math.floor(Date.now()/1000)}){
  if(!catalog||!stepUp||!Array.isArray(ownerSubjects)||!ownerSubjects.length||
     ownerSubjects.some(v=>!id(v))||typeof googleAudience!=='string'||!googleAudience)throw Error('IAM_ADMIN_POLICY_REQUIRED');
  if(rolePublication!==null&&(typeof rolePublication.assertCurrent!=='function'||typeof rolePublication.mutate!=='function'))throw Error('REGISTER_PUBLICATION_CONFIG');
  Object.assign(this,{repository,catalog,stepUp,ownerSubjects:[...ownerSubjects],clock,rolePublication});
  this.legacyRoles=new AdminIam({googleAudience,ownerSubjects:new Set(ownerSubjects),clock});
 }
 async privileged(c,claims){
  if(this.rolePublication)await lockSecurityRevision(c);
  const actor=await this.catalog.actor(c,claims);
  if(actor.product!=='MASTER'||!['OWNER','ADMIN'].includes(actor.role))deny();
  if(this.rolePublication)await this.rolePublication.assertCurrent(c,claims);
  return actor;
 }
 async issue(claims,{operation,request}){
  const action=actionOf(operation,request);
  await this.repository.transaction(async c=>{
   const actor=await this.privileged(c,claims);
   if(operation==='ROLE_SET'&&actor.role!=='OWNER'&&!actor.canManageSubordinateRoles)deny();
  });
  return this.stepUp.issue(claims,action);
 }
 async mutate(claims,{operation,request,proof}){
  const action=actionOf(operation,request);
  if(!exact(proof,['challengeId','idToken','signature']))fail('IAM_REQUEST_INVALID',422);
  const consume=await this.stepUp.prepare(claims,action,proof);
  const transaction=fn=>this.rolePublication?this.rolePublication.mutate(claims,action,fn):this.repository.transaction(fn);
  if(operation==='TRUST_SET'){
   const ctl=new TrustControl({transaction},{ownerSubjects:this.ownerSubjects,clock:this.clock,
    assertCurrentBuildPolicy:this.catalog.assertCurrentBuildPolicy,assertStepUp:(c,verified,q)=>consume(c,verified,actionOf(operation,q))});
   return ctl.mutate(claims,request);
  }
  return transaction(async c=>{
   await lockSecurityRevision(c);
   const actor=await this.privileged(c,claims);
   if(actor.role!=='OWNER'&&!actor.canManageSubordinateRoles)deny();
   await consume(c,claims,action);
   // Original role mutation rechecks target and handles idempotency. Only a
   // genuinely new changed receipt may advance the IAM security revision.
   const prior=await replay(c,operationKey('iam-role',actor,request.requestId),request);
   const result=await this.legacyRoles.setRole(c,actor,request);
   if(result.changed&&!prior)await appendSecurityMutation(c,{eventType:'ROLE_CHANGED',actorUid:actor.uid,
    subjectUid:request.accountId,reasonCode:'ADMIN_ROLE_MUTATION'});
   return result;
  });
 }
 async lookup(claims,q){
  if(!exact(q,['by','value'])||!['accountId','installationId'].includes(q.by)||!id(q.value))fail('IAM_LOOKUP_INVALID',422);
  return this.repository.transaction(async c=>{
   const actor=await this.privileged(c,claims);
   await limit(c,actor.uid,'iam-r1-lookup',this.clock()*1000,24,60000);
   const filter=q.by==='installationId'?'JOIN p22_stage26.iam_trust_links f USING(uid) WHERE f.iid=$1':'WHERE a.uid=$1';
   const accounts=(await c.query(`SELECT a.uid,a.role,a.role_version,a.can_manage_subordinate_roles,i.subject,
    COALESCE(u.blocked,false) AS blocked,COALESCE(u.generation,1) AS generation
    FROM p22_stage26.authority a JOIN p22_stage26.identities i USING(uid)
    LEFT JOIN p22_stage26.iam_user_security u USING(uid) ${filter}
    AND i.issuer='https://accounts.google.com' ORDER BY a.uid LIMIT 21`,[q.value])).rows;
   const ctl=new TrustControl(this.repository,{ownerSubjects:this.ownerSubjects,clock:this.clock,assertStepUp:async()=>false});
   const result=[];
   for(const a of accounts.slice(0,20)){
    const role=this.ownerSubjects.includes(a.subject)?'OWNER':a.role==='OWNER'?'CLIENT':a.role;
    if(actor.role!=='OWNER'&&actor.uid!==a.uid&&!ctl.canManage(
     {uid:actor.uid,effectiveRole:actor.role,can_manage_subordinate_roles:actor.canManageSubordinateRoles},
     {...a,effectiveRole:role}))continue;
    const links=(await c.query(`SELECT l.iid,l.product,l.device_mode,l.status,l.revision,x.blocked,x.generation
     FROM p22_stage26.iam_trust_links l JOIN p22_stage26.installation_security x USING(iid)
     WHERE l.uid=$1 AND ($2::text IS NULL OR l.iid=$2) ORDER BY l.iid LIMIT 21`,[a.uid,q.by==='installationId'?q.value:null])).rows;
    result.push({accountId:a.uid,role,roleVersion:Number(a.role_version),canManageSubordinateRoles:role==='ADMIN'&&a.can_manage_subordinate_roles,
     blocked:a.blocked,generation:String(a.generation),installations:links.slice(0,20).map(l=>({installationId:l.iid,
      product:l.product,deviceMode:l.device_mode,status:l.status,trustRevision:String(l.revision),
      blocked:l.blocked,generation:String(l.generation)})),installationsTruncated:links.length>20});
   }
   return {source:'authoritative-sql',accounts:result,accountsTruncated:accounts.length>20};
  });
 }
}
