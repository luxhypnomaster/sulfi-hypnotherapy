import {sign,verify,fail,checkSession} from '../../core/security.mjs';
import {assertBoundSession} from './bound_session.mjs';
import {PostgresRepository} from '../../adapters/postgres.mjs';

const validId=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
const issuer='urn:alchemist:p22:iam-r1';
const kind='iam-r1-session';
const audience='protocol22-iam-r1';
const scopes=['client:public'];
const deny=()=>fail('AUTH_REQUIRED',401);
function validate(c){
 if(!c||!validId(c.sid)||!validId(c.sub)||!validId(c.iid)||
    !Number.isSafeInteger(c.rv)||c.rv<1||!['MASTER','CLIENT'].includes(c.product)||
    !Array.isArray(c.scopes)||c.scopes.length!==1||c.scopes[0]!==scopes[0]||
    c.exp<=c.iat)deny();
 return c;
}
export class RenewableTokenCodec {
 constructor({key,legacyKey,environment,clock=()=>Math.floor(Date.now()/1000)}){
  if(!Buffer.isBuffer(key)||key.length<32||!Buffer.isBuffer(legacyKey)||legacyKey.length<32||
     key.equals(legacyKey)||!validId(environment))throw Error('IAM_DISTINCT_TOKEN_KEY_REQUIRED');
  this.key=Buffer.from(key);this.issuer=issuer+':'+environment;
  this.audience=audience+':'+environment;this.clock=clock;
 }
 issue(session){
  const now=this.clock();
  const c={iss:this.issuer,aud:this.audience,kind,sub:session.uid,sid:session.sid,iid:session.iid,
   rv:session.roleVersion,product:session.product,scopes:session.scopes,iat:now,exp:session.expiresAt};
  validate(c);
  if(!Number.isSafeInteger(now)||!Number.isSafeInteger(c.exp)||c.exp<=now||c.exp-now>300)deny();
  return sign(c,this.key);
 }
 verify(token){
  return validate(verify(token,this.key,{issuer:this.issuer,audience:this.audience,kind,clock:this.clock}));
 }
}

// Only the read-only existing catalog implementation is reused in this adapter.
// No inherited legacy login, mutation, backup or operator routes are exposed.
// Server claims must come from RenewableTokenCodec.verify; never from JSON body.
export class RenewableCatalogRepository {
 constructor(repository,{ownerSubjects,assertCurrentBuildPolicy=null,clock=()=>Math.floor(Date.now()/1000)}){
  if(!Array.isArray(ownerSubjects)||ownerSubjects.some(v=>!validId(v)))throw Error('IAM_OWNER_POLICY_REQUIRED');
  if(assertCurrentBuildPolicy!==null&&typeof assertCurrentBuildPolicy!=='function')throw Error('IAM_BUILD_POLICY_INVALID');
  this.repository=repository;this.ownerSubjects=new Set(ownerSubjects);this.clock=clock;this.assertCurrentBuildPolicy=assertCurrentBuildPolicy;
 }
 transaction(fn){return this.repository.transaction(fn);}
 async session(sid,c){
  if(!c||!validId(sid))deny();
  const r=(await c.query(`SELECT s.*,a.role_version AS current_role_version,a.role,
   a.can_manage_subordinate_roles,i.issuer,i.subject
   FROM p22_stage26.sessions s JOIN p22_stage26.authority a USING(uid)
   JOIN p22_stage26.identities i USING(uid) WHERE s.sid=$1`,[sid])).rows[0];
  if(!r)return null;
  const {product}=await assertBoundSession(c,{sid:r.sid,sub:r.uid,iid:r.iid,rv:Number(r.role_version)},this.clock(),{assertCurrentBuildPolicy:this.assertCurrentBuildPolicy});
  if(r.issuer!=='https://accounts.google.com')deny();
  const role=product==='CLIENT'?'CLIENT':this.ownerSubjects.has(r.subject)?'OWNER':r.role==='OWNER'?'CLIENT':r.role;
  return {sid:r.sid,uid:r.uid,iid:r.iid,role,product,roleVersion:Number(r.current_role_version),
   expiresAt:Number(r.expires_at),revoked:r.revoked,scopes:r.scopes,version:Number(r.version),
   installationGeneration:Number(r.installation_generation),
   canManageSubordinateRoles:role==='ADMIN'&&r.can_manage_subordinate_roles};
 }
 async actor(c,claims){
  const row=await this.session(claims.sid,c);
  checkSession(row,claims,this.clock());
  if(row.product!==claims.product)deny();
  return row;
 }
 catalogSnapshot(c,head){return PostgresRepository.prototype.catalogSnapshot.call(this,c,head);}
 async read(claims,{scope,snapshotId}){
  // Reuse existing validation and hash/HEAD behavior, with new session checks
  // inside the same transaction. Product claim is checked against SQL as well.
  return PostgresRepository.prototype.readPublicCatalog.call({
   clock:this.clock,
   transaction:fn=>this.transaction(fn),
   session:async(sid,c)=>{if(sid!==claims.sid)deny();return this.actor(c,claims);},
   catalogSnapshot:(c,head)=>this.catalogSnapshot(c,head)
  },claims,{scope,snapshotId});
 }
}
