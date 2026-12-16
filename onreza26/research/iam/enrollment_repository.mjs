import {randomUUID} from 'node:crypto';
import {enrollmentDenied as deny,newEnrollmentChallenge,enrollmentNonces,enrollmentTranscript,assertEnrollmentProof} from './enrollment_crypto.mjs';
import {insertBoundAccess} from './issue_access.mjs';
import {lockSecurityRevision,appendSecurityMutation} from './security_revision.mjs';

// Candidate only: trusted adapters are required, not client-supplied flags.
// No production route is enabled. Verification of provider evidence takes place
// before the write transaction; the challenge and current policy/state are
// rechecked under lock before any durable mutation.
const id=/^[A-Za-z0-9_-]{1,128}$/;
const validId=v=>typeof v==='string'&&id.test(v);
const hex=v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);
const allowedProduct=v=>['MASTER','CLIENT'].includes(v); // PRO not admitted yet.
const S='p22_stage26.';
function challengeFrom(row) {
 if(!row||row.consumed_at!=null)deny();
 const ch={purpose:row.purpose,iid:row.proposed_iid,product:row.requested_product,
  environment:row.environment,audience:row.audience,existingKeyVersion:row.existing_key_version==null?null:Number(row.existing_key_version),
  challengeId:row.challenge_id,nonce:row.nonce,createdAt:Number(row.created_at),expiresAt:Number(row.expires_at)};
 enrollmentTranscript(ch);return ch;
}
function current(ch,environment,audience,now) {
 if(ch.environment!==environment||ch.audience!==audience||!allowedProduct(ch.product)||
    !Number.isSafeInteger(now)||now<ch.createdAt||now>=ch.expiresAt)deny();
}
function googleClaims(g,nonce,audience,now) {
 if(!g||g.iss!=='https://accounts.google.com'||g.aud!==audience||g.nonce!==nonce||
    g.emailVerified!==true||typeof g.sub!=='string'||!/^[A-Za-z0-9_-]{1,200}$/.test(g.sub)||
    !Number.isSafeInteger(g.exp)||g.exp<=now||!Number.isSafeInteger(g.iat)||
    g.iat>now+60||g.exp<=g.iat||g.exp-g.iat>3700)deny();
}
function attested(a,ch,fingerprint,nonce) {
 if(!a||a.product!==ch.product||a.keyFingerprint!==fingerprint||a.challenge!==nonce||
    typeof a.packageName!=='string'||a.packageName.length<1||a.packageName.length>255||
    !hex(a.signerSha256)||typeof a.method!=='string'||a.method.length<1||a.method.length>64||
    !Number.isSafeInteger(a.policyRevision)||a.policyRevision<1)deny();
 return {product:a.product,keyFingerprint:a.keyFingerprint,packageName:a.packageName,
  signerSha256:a.signerSha256,method:a.method,policyRevision:a.policyRevision};
}
async function registered(c,iid,{lock=false}={}) {
 const {rows}=await c.query(`SELECT i.*,x.blocked,x.generation
  FROM p22_stage26.iam_installation_identity i JOIN p22_stage26.installations anchor USING(iid)
  JOIN p22_stage26.installation_security x USING(iid)
  WHERE i.iid=$1${lock?' FOR UPDATE OF anchor,i,x':''}`,[iid]);
 return rows[0];
}
function validateRegistered(row,ch,fingerprint) {
 if(!row||row.blocked!==false||row.product!==ch.product||row.device_mode!=='PERSONAL'||
    String(row.key_version)!==String(ch.existingKeyVersion)||
    (fingerprint!==undefined&&row.key_fingerprint!==fingerprint))deny();
}
function pending(){const e=new Error('IAM_ENROLLMENT_PENDING');e.code='IAM_ENROLLMENT_PENDING';e.status=409;throw e;}
export class EnrollmentRepository {
 constructor(repository,{environment,audience,googleAudience,verifyGoogle,verifyAttestation,
  assertCurrentBuildPolicy,admitAttempt,allowNew=false,recordEnrollment=null,resolveAdmission=null,assertAccess=null,resolveExternalDevice=null,offerEnrollment=null,authorizeLocalEnrollment=null,clock=()=>Math.floor(Date.now()/1000)}) {
  if(!validId(environment)||!validId(audience)||typeof googleAudience!=='string'||!googleAudience||
     ![verifyGoogle,verifyAttestation,assertCurrentBuildPolicy,admitAttempt].every(x=>typeof x==='function'))
   throw Error('IAM_ENROLLMENT_ADAPTERS_REQUIRED');
  if(recordEnrollment!==null&&typeof recordEnrollment!=='function')throw Error('IAM_ACCOUNT_TRACKING_CONFIG');
  if((resolveAdmission===null)!==(resolveExternalDevice===null)||(resolveAdmission===null)!==(offerEnrollment===null)||
     resolveAdmission!==null&&(typeof resolveExternalDevice!=='function'||typeof offerEnrollment!=='function')||
     (authorizeLocalEnrollment===null&&(resolveAdmission===null)!==(assertAccess===null))||
     (authorizeLocalEnrollment!==null&&(resolveAdmission!==null||typeof authorizeLocalEnrollment!=='function'||typeof assertAccess!=='function'))||
     resolveAdmission!==null&&(typeof resolveAdmission!=='function'||typeof assertAccess!=='function'))throw Error('IAM_ENROLLMENT_AUTHORITY_CONFIG');
  Object.assign(this,{repository,environment,audience,googleAudience,verifyGoogle,verifyAttestation,
   assertCurrentBuildPolicy,admitAttempt,allowNew,clock,recordEnrollment,resolveAdmission,assertAccess,resolveExternalDevice,offerEnrollment,authorizeLocalEnrollment});
 }
 async issue({purpose,iid,product}) {
  if(!['REGISTER','LINK'].includes(purpose)||!validId(iid)||!allowedProduct(product))deny();
  if(await this.admitAttempt({phase:'issue',iid,purpose})!==true)deny();
  return this.repository.transaction(async c=>{
   // Conservative global fence for the rare interactive enrollment flow only.
   const revision=await lockSecurityRevision(c);
   let existingKeyVersion=null;
   if(purpose==='REGISTER'){
    if((await c.query('SELECT iid FROM '+S+'installations WHERE iid=$1',[iid])).rows.length)deny();
   }else{
    let row=await registered(c,iid);
    if(!row&&this.resolveExternalDevice!==null){
     if((await c.query('SELECT iid FROM '+S+'installations WHERE iid=$1',[iid])).rows.length)deny();
     row=await this.resolveExternalDevice({iid,product});
     if(!row)pending(); // no fresh chooser or new key while awaiting OWNER admission
    }
    if(!row||row.blocked!==false||row.product!==product||row.device_mode!=='PERSONAL')deny();
    existingKeyVersion=Number(row.key_version);
   }
   const ch=newEnrollmentChallenge({purpose,iid,product,existingKeyVersion,
    environment:this.environment,audience:this.audience},this.clock());
   await c.query(`INSERT INTO p22_stage26.iam_enrollment_challenges
    (challenge_id,nonce,purpose,proposed_iid,requested_product,environment,audience,existing_key_version,created_at,expires_at,security_revision)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [ch.challengeId,ch.nonce,ch.purpose,ch.iid,ch.product,ch.environment,ch.audience,ch.existingKeyVersion,ch.createdAt,ch.expiresAt,revision]);
   // Client knows familyId = challengeId even if the successful response is lost.
   return ch;
  });
 }
 async complete({challengeId,idToken,spki,signature,secret,attestation}) {
  if(!validId(challengeId))deny();
  if(await this.admitAttempt({phase:'complete',challengeId})!==true)deny();
  const ch=await this.repository.transaction(async c=>{
   const row=(await c.query('SELECT * FROM '+S+'iam_enrollment_challenges WHERE challenge_id=$1',[challengeId])).rows[0];
   const v=challengeFrom(row);current(v,this.environment,this.audience,this.clock());return v;
  });
  const {fingerprint,secretDigest}=assertEnrollmentProof(ch,{idToken,spki,secret,signature});
  const nonces=enrollmentNonces(ch);
  const identity=await this.verifyGoogle({idToken,expectedNonce:nonces.googleNonce,audience:this.googleAudience});
  googleClaims(identity,nonces.googleNonce,this.googleAudience,this.clock());
  let evidence;
  if(ch.purpose==='REGISTER'){
   evidence=attested(await this.verifyAttestation({attestation,expectedNonce:nonces.attestationNonce,
    expectedProduct:ch.product,expectedSpki:spki}),ch,fingerprint,nonces.attestationNonce);
  }
  const result=await this.repository.transaction(async c=>{
   const revision=await lockSecurityRevision(c);
   const row=(await c.query('SELECT * FROM '+S+'iam_enrollment_challenges WHERE challenge_id=$1 FOR UPDATE',[challengeId])).rows[0];
   if(!row||String(row.security_revision)!==revision)deny();
   const locked=challengeFrom(row),now=this.clock();
   current(locked,this.environment,this.audience,now);
   if(JSON.stringify(enrollmentTranscript(locked))!==JSON.stringify(enrollmentTranscript(ch)))deny();
   googleClaims(identity,nonces.googleNonce,this.googleAudience,now);
   let installation,externalOnly=false;
   if(ch.purpose==='LINK'){
    installation=await registered(c,ch.iid,{lock:true});
    if(!installation&&this.resolveExternalDevice!==null){
     if((await c.query('SELECT iid FROM '+S+'installations WHERE iid=$1',[ch.iid])).rows.length)deny();
     installation=await this.resolveExternalDevice({iid:ch.iid,product:ch.product});
     if(!installation)pending();
     externalOnly=true;
    }
    validateRegistered(installation,ch,fingerprint);
    if(!Buffer.from(installation.public_key_spki).equals(Buffer.from(spki,'base64url')))deny();
    evidence={product:installation.product,keyFingerprint:installation.key_fingerprint,
     packageName:installation.package_name,signerSha256:installation.signer_sha256,
     method:installation.verification_method,policyRevision:Number(installation.verification_policy_revision)};
   }else if((await c.query('SELECT iid FROM '+S+'installations WHERE iid=$1',[ch.iid])).rows.length)deny();
   // This policy adapter uses protected CURRENT local/server policy only, no
   // client assertions or remote calls while holding SQL locks.
   if(await this.assertCurrentBuildPolicy(c,evidence)!==true)deny();
   let user=(await c.query('SELECT uid FROM '+S+'identities WHERE issuer=$1 AND subject=$2 FOR UPDATE',[identity.iss,identity.sub])).rows[0];
   const isNew=!user;
   // The verified external account assignment precedes SQL identity creation.
   const verifiedBinding={challengeId,issuer:identity.iss,subject:identity.sub,existingUid:user?.uid??null,
    product:ch.product,iid:ch.iid,keyFingerprint:fingerprint,publicKeySpki:spki,evidence,
    keyVersion:String(installation?.key_version??1),purpose:ch.purpose,scope:'client:public'};
   const grant=this.resolveAdmission===null?null:await this.resolveAdmission(verifiedBinding);
   if(this.resolveAdmission!==null&&!grant&&ch.purpose==='REGISTER'){
    // Persist verified pending evidence within this transaction; no positive
    // grant or GAS7 RPC. Only actual SQL commit permits the pending response.
    await this.offerEnrollment(verifiedBinding,c);
    return {pending:true};
   }
   // DIRECT uses actual verified registry accounts, never a fabricated device grant.
   const account=this.authorizeLocalEnrollment===null?null:await this.authorizeLocalEnrollment(verifiedBinding);
   const roleGrant=grant??account;
   const admittedUid=roleGrant?.uid??null;
   if(account!==null&&(!validId(admittedUid)||user&&user.uid!==admittedUid||
     !['OWNER','ADMIN','EDITOR','AUTHOR','CLIENT'].includes(account.role)||!Number.isSafeInteger(account.roleVersion)||
     account.roleVersion<1||typeof account.canManageSubordinateRoles!=='boolean'||!/^[1-9][0-9]{0,18}$/.test(account.userGeneration)))deny();
   if(this.resolveAdmission!==null&&(!validId(admittedUid)||user&&user.uid!==admittedUid||
     !['OWNER','ADMIN','EDITOR','AUTHOR','CLIENT'].includes(grant.role)||
     !Number.isSafeInteger(grant.roleVersion)||grant.roleVersion<1||
     typeof grant.canManageSubordinateRoles!=='boolean'||
     ![grant.userGeneration,grant.trustRevision,grant.keyVersion].every(v=>typeof v==='string'&&/^[1-9][0-9]{0,18}$/.test(v))||
     typeof grant.installationGeneration!=='string'||!/^(0|[1-9][0-9]{0,18})$/.test(grant.installationGeneration)))deny();
   if(!user){
    if(!this.allowNew)deny();
    await c.query('INSERT INTO '+S+'identities(uid,issuer,subject) VALUES($1,$2,$3) ON CONFLICT(issuer,subject) DO NOTHING',[admittedUid??randomUUID(),identity.iss,identity.sub]);
    user=(await c.query('SELECT uid FROM '+S+'identities WHERE issuer=$1 AND subject=$2 FOR UPDATE',[identity.iss,identity.sub])).rows[0];
    if(!user||admittedUid!==null&&user.uid!==admittedUid)deny();
    await c.query('INSERT INTO '+S+'authority(uid) VALUES($1) ON CONFLICT DO NOTHING',[user.uid]);
   }
   const uid=user.uid;
   if(this.recordEnrollment)await this.recordEnrollment(c,uid,{isNew,verified:identity});
   await c.query('INSERT INTO '+S+'iam_user_security(uid) VALUES($1) ON CONFLICT DO NOTHING',[uid]);
   const us=(await c.query('SELECT blocked,generation FROM '+S+'iam_user_security WHERE uid=$1 FOR UPDATE',[uid])).rows[0];
   const role=(await c.query('SELECT role,role_version,can_manage_subordinate_roles FROM '+S+'authority WHERE uid=$1 FOR UPDATE',[uid])).rows[0];
   if(!us||us.blocked!==false||!role)deny();
   if(roleGrant){
    // SQL is a projection of the fenced external grant. Never overwrite a
    // locally blocked account or roll a local revocation generation backward.
    if(BigInt(us.generation)>BigInt(roleGrant.userGeneration)||BigInt(role.role_version)>BigInt(roleGrant.roleVersion))deny();
    if(!isNew&&BigInt(role.role_version)===BigInt(roleGrant.roleVersion)&&
     (role.role!==roleGrant.role||role.can_manage_subordinate_roles!==roleGrant.canManageSubordinateRoles)&&
     !(roleGrant.role==='OWNER'&&role.role==='CLIENT'&&!role.can_manage_subordinate_roles))deny();
    await c.query('UPDATE '+S+'authority SET role=$2,role_version=$3,can_manage_subordinate_roles=$4 WHERE uid=$1',
     [uid,roleGrant.role,roleGrant.roleVersion,roleGrant.canManageSubordinateRoles]);
    await c.query('UPDATE '+S+'iam_user_security SET generation=$2 WHERE uid=$1',[uid,roleGrant.userGeneration]);
    us.generation=roleGrant.userGeneration;role.role_version=roleGrant.roleVersion;
   }
   if(ch.purpose==='REGISTER'||externalOnly){
    // After isolated 010 cutover: installations has only its stable iid anchor.
    await c.query('INSERT INTO '+S+'installations(iid) VALUES($1)',[ch.iid]);
    await c.query('INSERT INTO '+S+'installation_security(iid,blocked,generation) VALUES($1,false,$2)',[ch.iid,grant?.installationGeneration??1]);
    await c.query(`INSERT INTO p22_stage26.iam_installation_identity
     (iid,product,device_mode,key_id,public_key_spki,key_fingerprint,verification_method,verification_policy_revision,
      package_name,signer_sha256,verified_at,key_version)
     VALUES($1,$2,'PERSONAL',$3,$4,$5,$6,$7,$8,$9,CURRENT_TIMESTAMP,$10)`,
     [ch.iid,ch.product,randomUUID(),Buffer.from(spki,'base64url'),fingerprint,evidence.method,evidence.policyRevision,evidence.packageName,evidence.signerSha256,grant?.keyVersion??1]);
    installation={generation:grant?.installationGeneration??1,key_version:grant?.keyVersion??1};
   }else if(grant){
    if(BigInt(installation.generation)>BigInt(grant.installationGeneration))deny();
    await c.query('UPDATE '+S+'installation_security SET generation=$2 WHERE iid=$1',[ch.iid,grant.installationGeneration]);
    installation.generation=grant.installationGeneration;
   }
   const prior=(await c.query('SELECT status,revision FROM '+S+'iam_trust_links WHERE uid=$1 AND iid=$2 FOR UPDATE',[uid,ch.iid])).rows[0];
   if(prior?.status==='BLOCKED')deny(); // explicit admin block is not ordinary logout.
   if(grant&&prior&&(BigInt(prior.revision)>BigInt(grant.trustRevision)||
     prior.status!=='ACTIVE'&&BigInt(prior.revision)===BigInt(grant.trustRevision)))deny();
   await c.query(`UPDATE p22_stage26.iam_trust_links SET status='REVOKED',revision=revision+1,revoked_at=CURRENT_TIMESTAMP
    WHERE iid=$1 AND uid<>$2 AND status='ACTIVE'`,[ch.iid,uid]);
   await c.query(`UPDATE p22_stage26.iam_session_families SET revoked_at=CURRENT_TIMESTAMP WHERE iid=$1 AND revoked_at IS NULL`,[ch.iid]);
   await c.query('UPDATE '+S+'sessions SET revoked=true,version=version+1 WHERE iid=$1 AND NOT revoked',[ch.iid]);
   const linked=(await c.query(`INSERT INTO p22_stage26.iam_trust_links
    (uid,iid,product,device_mode,status,revision,confirmed_at) VALUES($1,$2,$3,'PERSONAL','ACTIVE',COALESCE($4::bigint,1),CURRENT_TIMESTAMP)
    ON CONFLICT(uid,iid) DO UPDATE SET status='ACTIVE',revision=COALESCE($4::bigint,iam_trust_links.revision+1),
      confirmed_at=CURRENT_TIMESTAMP,revoked_at=NULL
    WHERE iam_trust_links.status<>'BLOCKED' RETURNING revision`,[uid,ch.iid,ch.product,grant?.trustRevision??null])).rows[0];
   if(!linked)deny();
   const consumed=await c.query(`UPDATE p22_stage26.iam_enrollment_challenges SET consumed_at=$2
    WHERE challenge_id=$1 AND consumed_at IS NULL AND created_at<=$2 AND expires_at>$2 RETURNING challenge_id`,[challengeId,now]);
   if(consumed.rows.length!==1)deny();
   const familyId=challengeId;
   await c.query(`INSERT INTO p22_stage26.iam_session_families
    (family_id,uid,iid,trust_revision,installation_generation,user_generation,key_version,resume_digest)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
    [familyId,uid,ch.iid,linked.revision,installation.generation,us.generation,installation.key_version,secretDigest]);
   await appendSecurityMutation(c,{eventType:ch.purpose==='REGISTER'?'INSTALLATION_REGISTERED':'INSTALLATION_LINKED',actorUid:uid,subjectUid:uid,iid:ch.iid,reasonCode:'GOOGLE_AND_KEY_PROOF'});
   const session=await insertBoundAccess(c,{uid,iid:ch.iid,product:ch.product,familyId,roleVersion:role.role_version,
    installationGeneration:installation.generation,requestId:challengeId,now});
   if(this.assertAccess!==null)session.identity=await this.assertAccess(c,session);
   return {familyId,session};
  });
  if(result?.pending===true)pending();
  return result;
 }
}
