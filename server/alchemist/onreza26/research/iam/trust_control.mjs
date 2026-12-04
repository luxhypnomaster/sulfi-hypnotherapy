import {assertBoundSession} from './bound_session.mjs';
import {lockSecurityRevision,appendSecurityMutation} from './security_revision.mjs';
const S='p22_stage26.';
const deny=(code='IAM_SECURITY_DENIED',status=403)=>{const e=new Error(code);e.code=code;e.status=status;throw e;};
const id=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
const version=v=>typeof v==='string'&&/^[1-9][0-9]{0,18}$/.test(v);
const one=async(c,sql,args)=>(await c.query(sql,args)).rows[0];
const accountSql=`SELECT a.uid,a.role,a.role_version,a.can_manage_subordinate_roles,i.issuer,i.subject
 FROM p22_stage26.authority a JOIN p22_stage26.identities i USING(uid)`;

// Isolated internal service; caller supplies only already signature-verified
// claims. No runtime routes. Role derives from protected server owner config
// and current SQL, never from a role or product in a request body.
export class TrustControl {
 constructor(repository,{ownerSubjects,assertStepUp,assertCurrentBuildPolicy=null,clock=()=>Math.floor(Date.now()/1000)}) {
  if(!Array.isArray(ownerSubjects)||ownerSubjects.length===0||ownerSubjects.some(v=>!id(v))||
     typeof assertStepUp!=='function')throw Error('IAM_ADMIN_POLICY_REQUIRED');
  if(assertCurrentBuildPolicy!==null&&typeof assertCurrentBuildPolicy!=='function')throw Error('IAM_BUILD_POLICY_INVALID');
  Object.assign(this,{repository,ownerSubjects:new Set(ownerSubjects),assertStepUp,clock,assertCurrentBuildPolicy});
 }
 role(row) {
  if(!row||row.issuer!=='https://accounts.google.com')deny();
  if(this.ownerSubjects.has(row.subject))return 'OWNER';
  return row.role==='OWNER'?'CLIENT':row.role;
 }
 async account(c,uid) {
  const row=await one(c,accountSql+' WHERE a.uid=$1 FOR SHARE OF a,i',[uid]);
  if(!row)deny();
  return {...row,effectiveRole:this.role(row)};
 }
 canManage(actor,target) {
  // Never administer oneself or a configured/claimed OWNER through this service.
  if(actor.uid===target.uid||target.effectiveRole==='OWNER'||target.role==='OWNER')return false;
  if(actor.effectiveRole==='OWNER')return true;
  if(actor.effectiveRole!=='ADMIN')return false;
  if(['CLIENT','EDITOR','AUTHOR'].includes(target.effectiveRole))return true;
  return actor.can_manage_subordinate_roles===true&&target.effectiveRole==='ADMIN'&&target.can_manage_subordinate_roles!==true;
 }
 async revokeCredentials(c,where,args) {
  // where is selected by this module, never interpolated from input.
  await c.query('UPDATE '+S+'iam_session_families SET revoked_at=CURRENT_TIMESTAMP WHERE revoked_at IS NULL AND '+where,args);
  await c.query('UPDATE '+S+'sessions SET revoked=true,version=version+1 WHERE NOT revoked AND '+where,args);
 }
 logout(claims){return this.mutate(claims,{scope:'LINK',action:'LOGOUT',uid:claims?.sub,iid:claims?.iid});}
 async mutate(claims,q) {
  if(!q||!['LOGOUT','BLOCK','UNBLOCK'].includes(q.action)||!['LINK','USER','INSTALLATION'].includes(q.scope)||
     ((q.action!=='LOGOUT'||q.expectedVersion!==undefined)&&!version(q.expectedVersion))||!id(claims?.sub)||!id(claims?.iid)||
     Object.keys(q).some(k=>!['action','scope','uid','iid','expectedVersion'].includes(k)))deny('IAM_SECURITY_INVALID',422);
  const own=q.action==='LOGOUT';
  if((q.scope==='USER'||q.scope==='LINK')&&!id(q.uid) ||
     (q.scope==='INSTALLATION'||q.scope==='LINK')&&!id(q.iid) ||
     (q.scope==='USER'&&q.iid!==undefined)||(q.scope==='INSTALLATION'&&q.uid!==undefined)||
     (own&&(q.scope!=='LINK'||q.uid!==claims.sub||q.iid!==claims.iid)))deny('IAM_SECURITY_INVALID',422);
  return this.repository.transaction(async c=>{
   await lockSecurityRevision(c);
   const {product}=await assertBoundSession(c,claims,this.clock(),{assertCurrentBuildPolicy:this.assertCurrentBuildPolicy});
   const actor=await this.account(c,claims.sub);
   if(!own){
    if(product!=='MASTER'||!['OWNER','ADMIN'].includes(actor.effectiveRole))deny();
    // Trusted action-specific, one-use/current step-up adapter; must consume
    // proof in this transaction, never accept a client 'confirmed' flag.
    if(await this.assertStepUp(c,claims,q)!==true)deny('IAM_STEP_UP_REQUIRED');
   }
   let state,changed=false,observedVersion=q.expectedVersion;
   const block=q.action==='BLOCK';
   if(q.scope==='LINK'){
    const target=await this.account(c,q.uid);
    if(!own&&!this.canManage(actor,target))deny();
    const row=await one(c,'SELECT status,revision FROM '+S+'iam_trust_links WHERE uid=$1 AND iid=$2 FOR UPDATE',[q.uid,q.iid]);
    if(!row||q.expectedVersion!==undefined&&String(row.revision)!==q.expectedVersion)deny('IAM_SECURITY_VERSION_CHANGED',409);
    observedVersion=String(row.revision);
    if(own&&row.status!=='ACTIVE')deny();
    // UNBLOCK returns to REVOKED, not ACTIVE. Google+key must re-enroll.
    if(q.action==='UNBLOCK'&&row.status!=='BLOCKED')deny('IAM_SECURITY_STATE_INVALID',409);
    state=block?'BLOCKED':'REVOKED';
    changed=row.status!==state;
    if(changed){
     await c.query('UPDATE '+S+'iam_trust_links SET status=$3,revision=revision+1,revoked_at=CURRENT_TIMESTAMP WHERE uid=$1 AND iid=$2',[q.uid,q.iid,state]);
     await this.revokeCredentials(c,'uid=$1 AND iid=$2',[q.uid,q.iid]);
    }
   }else if(q.scope==='USER'){
    const target=await this.account(c,q.uid);
    if(!this.canManage(actor,target))deny();
    await c.query('INSERT INTO '+S+'iam_user_security(uid) VALUES($1) ON CONFLICT DO NOTHING',[q.uid]);
    const row=await one(c,'SELECT blocked,generation FROM '+S+'iam_user_security WHERE uid=$1 FOR UPDATE',[q.uid]);
    if(!row||String(row.generation)!==q.expectedVersion)deny('IAM_SECURITY_VERSION_CHANGED',409);
    changed=row.blocked!==block;state=block?'BLOCKED':'REVOKED';
    if(changed){
     await c.query('UPDATE '+S+'iam_user_security SET blocked=$2,generation=generation+1 WHERE uid=$1',[q.uid,block]);
     await this.revokeCredentials(c,'uid=$1',[q.uid]);
    }
   }else{
    if(q.iid===claims.iid)deny();
    // Check ALL historical/protected links, not just the current account.
    const linked=(await c.query('SELECT uid FROM '+S+'iam_trust_links WHERE iid=$1 ORDER BY uid',[q.iid])).rows;
    if(linked.length===0)deny();
    for(const {uid} of linked)if(!this.canManage(actor,await this.account(c,uid)))deny();
    const row=await one(c,'SELECT blocked,generation FROM '+S+'installation_security WHERE iid=$1 FOR UPDATE',[q.iid]);
    if(!row||String(row.generation)!==q.expectedVersion)deny('IAM_SECURITY_VERSION_CHANGED',409);
    changed=row.blocked!==block;state=block?'BLOCKED':'REVOKED';
    if(changed){
     await c.query('UPDATE '+S+'installation_security SET blocked=$2,generation=generation+1 WHERE iid=$1',[q.iid,block]);
     await this.revokeCredentials(c,'iid=$1',[q.iid]);
    }
   }
   const revision=changed?await appendSecurityMutation(c,{eventType:q.scope+'_'+q.action,actorUid:actor.uid,
    subjectUid:q.uid??null,iid:q.iid??null,reasonCode:own?'USER_LOGOUT':'ADMIN_SECURITY_MUTATION'}):null;
   return {changed,state,securityRevision:revision,version:changed?(BigInt(observedVersion)+1n).toString():observedVersion};
  });
 }
}
