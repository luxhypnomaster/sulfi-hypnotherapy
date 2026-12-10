import {sign,verify,fail,checkSession} from '../../core/security.mjs';
import {assertBoundSession} from './bound_session.mjs';
import {PostgresRepository} from '../../adapters/postgres.mjs';
import {projectionRefKey} from '../../core/catalog_metadata.mjs';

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
 constructor({key,legacyKey=null,environment,clock=()=>Math.floor(Date.now()/1000)}){
  if(!Buffer.isBuffer(key)||key.length<32||
     legacyKey!==null&&(!Buffer.isBuffer(legacyKey)||legacyKey.length<32||key.equals(legacyKey))||
     !validId(environment))throw Error('IAM_DISTINCT_TOKEN_KEY_REQUIRED');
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
 constructor(repository,{ownerSubjects,assertCurrentBuildPolicy=null,assertExternalGrant=null,clock=()=>Math.floor(Date.now()/1000)}){
  if(!Array.isArray(ownerSubjects)||ownerSubjects.some(v=>!validId(v)))throw Error('IAM_OWNER_POLICY_REQUIRED');
  if(assertCurrentBuildPolicy!==null&&typeof assertCurrentBuildPolicy!=='function')throw Error('IAM_BUILD_POLICY_INVALID');
  if(assertExternalGrant!==null&&typeof assertExternalGrant!=='function')throw Error('IAM_EXTERNAL_AUTHORITY_CONFIG');
  this.repository=repository;this.ownerSubjects=new Set(ownerSubjects);this.clock=clock;this.assertCurrentBuildPolicy=assertCurrentBuildPolicy;this.assertExternalGrant=assertExternalGrant;
 }
 transaction(fn){return this.repository.transaction(fn);}
 async session(sid,c){
  if(!c||!validId(sid))deny();
  const r=(await c.query(`SELECT s.*,a.role_version AS current_role_version,a.role,
   a.can_manage_subordinate_roles,i.issuer,i.subject
   FROM p22_stage26.sessions s JOIN p22_stage26.authority a USING(uid)
   JOIN p22_stage26.identities i USING(uid) WHERE s.sid=$1`,[sid])).rows[0];
  if(!r)return null;
  const binding=await assertBoundSession(c,{sid:r.sid,sub:r.uid,iid:r.iid,rv:Number(r.role_version)},this.clock(),{assertCurrentBuildPolicy:this.assertCurrentBuildPolicy,includeAuthorityBinding:this.assertExternalGrant!==null});
  const {product}=binding;
  if(r.issuer!=='https://accounts.google.com')deny();
  let role=product==='CLIENT'?'CLIENT':this.ownerSubjects.has(r.subject)?'OWNER':r.role==='OWNER'?'CLIENT':r.role;
  if(this.assertExternalGrant!==null){
   // A local role or OWNER bootstrap is necessary, never sufficient. Exact
   // positive admission must match the current externally fenced grant.
   const grant={issuer:r.issuer,subject:r.subject,uid:r.uid,iid:r.iid,product,role,
    scope:'client:public',roleVersion:Number(r.current_role_version),accountRole:r.role,accountCanManageSubordinateRoles:r.can_manage_subordinate_roles===true,
    canManageSubordinateRoles:role==='ADMIN'&&r.can_manage_subordinate_roles===true,
    keyFingerprint:binding.keyFingerprint,keyVersion:binding.keyVersion,
    trustRevision:binding.trustRevision,userGeneration:binding.userGeneration,
    installationGeneration:binding.installationGeneration};
   if(await this.assertExternalGrant(grant)!==true){
    // A verified BASE link may belong to a staff account. Exact current
    // external proof, not the package or SQL role, selects effective CLIENT.
    if(role==='CLIENT'||await this.assertExternalGrant({...grant,role:'CLIENT',canManageSubordinateRoles:false})!==true)
      fail('IAM_EXTERNAL_GRANT_DENIED',403);
    role='CLIENT';
   }
  }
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
 async read(claims,{scope,snapshotId,acceptSchemaVersion}){
  if(acceptSchemaVersion!==undefined){
   if(acceptSchemaVersion!==2)fail('UNSUPPORTED_SNAPSHOT_VERSION',422);
   return this.readProjection(claims,{scope,snapshotId});
  }
  // Reuse existing validation and hash/HEAD behavior, with new session checks
  // inside the same transaction. Product claim is checked against SQL as well.
  return PostgresRepository.prototype.readPublicCatalog.call({
   clock:this.clock,
   transaction:fn=>this.transaction(async c=>{
    if(this.assertExternalGrant===null)return fn(c);
    // Keep v1 for the core release, but apply the current restrictive local
    // snapshot/root/blob deny to the exact canonical material it discloses.
    const fence=(await c.query("SELECT recovery_status FROM p22_stage26.iam_security_state WHERE scope='global' FOR SHARE")).rows;
    if(fence.length!==1||fence[0].recovery_status!=='READY')fail('IAM_RECOVERY_CLOSED');
    const result=await fn(c);
    const hash=snapshotId===undefined?result.snapshotHash:snapshotId.slice(7);
    if(!/^[a-f0-9]{64}$/.test(hash??''))fail('SNAPSHOT_INTEGRITY_FAILURE');
    const pins=new Set();
    if(snapshotId!==undefined){
     if(!Array.isArray(result.items))fail('SNAPSHOT_INTEGRITY_FAILURE');
     for(const item of result.items){
      if(!Array.isArray(item.dependencies))fail('SNAPSHOT_INTEGRITY_FAILURE');
      for(const pin of [item,...item.dependencies]){
       if(!/^[a-f0-9]{64}$/.test(pin?.sha256??''))fail('SNAPSHOT_INTEGRITY_FAILURE');
       pins.add(pin.sha256);
      }
     }
    }
    const blocked=(await c.query("SELECT 1 FROM p22_stage26.iam_content_denials WHERE (pin_kind='SNAPSHOT' AND pin_hash=$1) OR (pin_kind IN ('ROOT','BLOB') AND pin_hash=ANY($2::text[])) LIMIT 1",[hash,[...pins]])).rows;
    if(blocked.length)fail('IAM_CONTENT_SECURITY_DENIED',403);
    return result;
   }),
   session:async(sid,c)=>{if(sid!==claims.sid)deny();return this.actor(c,claims);},
   catalogSnapshot:(c,head)=>this.catalogSnapshot(c,head)
  },claims,{scope,snapshotId});
 }
 async readProjection(claims,{scope,snapshotId}){
  if(scope!=='client:public')fail('SCOPE_DENIED',403);
  if(snapshotId!==undefined&&(typeof snapshotId!=='string'||!/^sha256-[a-f0-9]{64}$/.test(snapshotId)))fail('INVALID_SNAPSHOT_ID',422);
  return this.transaction(async c=>{
   const fence=(await c.query("SELECT recovery_status FROM p22_stage26.iam_security_state WHERE scope='global' FOR SHARE")).rows;
   if(fence.length!==1||fence[0].recovery_status!=='READY')fail('IAM_RECOVERY_CLOSED');
   await this.actor(c,claims);
   const old=(await c.query('SELECT version,payload FROM p22_stage26.heads WHERE scope=$1 FOR SHARE',[scope])).rows[0];
   if(!old||old.payload.scope!==scope||Number(old.version)!==old.payload.catalogRevision)fail('HEAD_UNAVAILABLE',404);
   const base=await this.catalogSnapshot(c,old.payload);
   const scoped={
    catalogProjectionSources:PostgresRepository.prototype.catalogProjectionSources,
    assertProjectionRegisteredMedia:PostgresRepository.prototype.assertProjectionRegisteredMedia
   };
   const result=await PostgresRepository.prototype.readCatalogProjectionCompanion.call(scoped,c,old.payload);
   if(!result)fail('PROJECTION_UNAVAILABLE',409);
   if(snapshotId!==undefined&&snapshotId!==result.head.snapshotId)fail('HEAD_CHANGED',409);
   // Exact current root/denial mapping only. A model digest is not a ROOT
   // hash and a course has no independent existing ROOT download binding.
   const byId=new Map(base.items.map(i=>[i.contentId,i]));
   const roots=new Set(),rootHashes=new Set();
   for(const item of result.snapshot.items){
    const canonical=byId.get(item.contentId);
    if(!canonical?.capsuleV2||canonical.course||canonical.sha256!==item.sha256)
     fail('PROJECTION_DENY_MAPPING_REQUIRED',409);
    roots.add(projectionRefKey(item.node));rootHashes.add(canonical.sha256);
   }
   if(result.snapshot.nodes.some(n=>!roots.has(projectionRefKey(n.ref))||
       n.card.visibility!=='public'||n.card.provenance!=='P22_PUBLISHED'))
    fail('PROJECTION_DISCLOSURE_REQUIRED',409);
   const denied=(await c.query("SELECT 1 FROM p22_stage26.iam_content_denials WHERE (pin_kind='SNAPSHOT' AND pin_hash=ANY($1::text[])) OR (pin_kind='ROOT' AND pin_hash=ANY($2::text[])) OR (pin_kind='BLOB' AND pin_hash=ANY($3::text[])) LIMIT 1",
    [[old.payload.snapshotHash,result.head.snapshotHash],[...rootHashes],result.snapshot.files.map(f=>f.sha256)])).rows[0];
   if(denied)fail('IAM_CONTENT_SECURITY_DENIED',403);
   return snapshotId===undefined?result.head:result.snapshot;
  });
 }
}
