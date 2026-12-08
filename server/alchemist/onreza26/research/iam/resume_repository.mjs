import {insertBoundAccess} from './issue_access.mjs';
import {checkResumeSecret,newResumeChallenge,verifyResumeProof} from './resume_crypto.mjs';

// Isolated repository slice. No runtime routes or token issuance are enabled.
// Transactions must use the existing SERIALIZABLE PostgresRepository contract.
// Challenge state is bounded to one row per family; retry after a lost response
// reuses the pending challenge, then creates a fresh one after successful consume.
const denied=()=>{const e=new Error('IAM_RESUME_DENIED');e.code='IAM_RESUME_DENIED';e.status=401;throw e;};
const validId=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
const equalGeneration=(a,b)=>a!=null&&b!=null&&String(a)===String(b);
const toNumber=v=>{const n=Number(v);if(v==null||!Number.isSafeInteger(n)||n<0)denied();return n;};
const stateSql=`SELECT f.family_id,f.uid,f.iid,f.resume_digest,f.revoked_at,
 f.trust_revision,f.installation_generation,f.user_generation,f.key_version AS family_key_version,
 l.status,l.revision AS current_trust_revision,i.product,i.device_mode,i.key_version,
 i.public_key_spki,i.key_fingerprint,i.package_name,i.signer_sha256,i.verification_method,i.verification_policy_revision,
 u.blocked AS user_blocked,u.generation AS current_user_generation,
 s.blocked AS installation_blocked,s.generation AS current_installation_generation,
 a.role_version
 FROM p22_stage26.iam_session_families f
 JOIN p22_stage26.iam_trust_links l ON l.uid=f.uid AND l.iid=f.iid
 JOIN p22_stage26.iam_installation_identity i ON i.iid=f.iid
 JOIN p22_stage26.iam_user_security u ON u.uid=f.uid
 JOIN p22_stage26.installation_security s ON s.iid=f.iid
 JOIN p22_stage26.installations anchor ON anchor.iid=f.iid
 JOIN p22_stage26.authority a ON a.uid=f.uid
 JOIN p22_stage26.iam_security_state recovery ON recovery.scope='global' AND recovery.recovery_status='READY'
 WHERE f.family_id=$1
 FOR UPDATE OF f FOR SHARE OF l,i,u,s,anchor,a`;
function binding(row,environment,audience) {
 return {uid:row.uid,iid:row.iid,product:row.product,familyId:row.family_id,
  keyVersion:toNumber(row.key_version),environment,audience};
}
function active(row,secret) {
 if(!row || row.revoked_at!=null || row.status!=='ACTIVE' || row.user_blocked!==false ||
    row.installation_blocked!==false || row.device_mode!=='PERSONAL' ||
    !['MASTER','CLIENT'].includes(row.product) ||
    !equalGeneration(row.trust_revision,row.current_trust_revision) ||
    !equalGeneration(row.installation_generation,row.current_installation_generation) ||
    !equalGeneration(row.user_generation,row.current_user_generation) ||
    !equalGeneration(row.family_key_version,row.key_version))denied();
 // PRO intentionally fails closed until its step-up and access policy is implemented.
 checkResumeSecret(secret,row.resume_digest);
}
function storedChallenge(row,record,environment,audience) {
 if(!record || record.environment!==environment || record.audience!==audience ||
    !equalGeneration(record.key_version,row.key_version))denied();
 return {...binding(row,environment,audience),purpose:'P22_RESUME_V1',
  challengeId:record.challenge_id,nonce:record.nonce,
  createdAt:toNumber(record.created_at),expiresAt:toNumber(record.expires_at)};
}
export class ResumeRepository {
 constructor(repository,{environment,audience,assertCurrentBuildPolicy=null,assertAccess=null,clock=()=>Math.floor(Date.now()/1000)}) {
  if(!validId(environment)||!validId(audience))throw Error('IAM_ENVIRONMENT_REQUIRED');
  if(assertCurrentBuildPolicy!==null&&typeof assertCurrentBuildPolicy!=='function')throw Error('IAM_BUILD_POLICY_INVALID');
  if(assertAccess!==null&&typeof assertAccess!=='function')throw Error('IAM_RESUME_AUTHORITY_CONFIG');
  Object.assign(this,{repository,environment,audience,clock,assertCurrentBuildPolicy,assertAccess});
 }
 async assertBuild(c,row){
  if(this.assertCurrentBuildPolicy!==null&&await this.assertCurrentBuildPolicy(c,{product:row.product,
   keyFingerprint:row.key_fingerprint,packageName:row.package_name,signerSha256:row.signer_sha256,
   method:row.verification_method,policyRevision:Number(row.verification_policy_revision)})!==true)denied();
 }
 async issue({familyId,secret}) {
  if(!validId(familyId))denied();
  return this.repository.transaction(async c=>{
   const row=(await c.query(stateSql,[familyId])).rows[0];active(row,secret);await this.assertBuild(c,row);
   const now=this.clock();
   const old=(await c.query('SELECT * FROM p22_stage26.iam_resume_challenges WHERE family_id=$1 FOR UPDATE',[familyId])).rows[0];
   if(old && old.consumed_at==null && old.environment===this.environment && old.audience===this.audience &&
      equalGeneration(old.key_version,row.key_version) && toNumber(old.created_at)<=now && toNumber(old.expires_at)>now){
    return storedChallenge(row,old,this.environment,this.audience);
   }
   const ch=newResumeChallenge(binding(row,this.environment,this.audience),now);
   await c.query(`INSERT INTO p22_stage26.iam_resume_challenges
    (challenge_id,family_id,nonce,environment,audience,key_version,created_at,expires_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8)
    ON CONFLICT(family_id) DO UPDATE SET challenge_id=EXCLUDED.challenge_id,nonce=EXCLUDED.nonce,
    environment=EXCLUDED.environment,audience=EXCLUDED.audience,key_version=EXCLUDED.key_version,
    created_at=EXCLUDED.created_at,expires_at=EXCLUDED.expires_at,consumed_at=NULL`,
    [ch.challengeId,familyId,ch.nonce,ch.environment,ch.audience,ch.keyVersion,ch.createdAt,ch.expiresAt]);
   return ch;
  });
 }
 async consume({familyId,challengeId,secret,signature}) {
  if(!validId(familyId)||!validId(challengeId))denied();
  return this.repository.transaction(async c=>{
   const row=(await c.query(stateSql,[familyId])).rows[0];active(row,secret);await this.assertBuild(c,row);
   const record=(await c.query('SELECT * FROM p22_stage26.iam_resume_challenges WHERE family_id=$1 AND challenge_id=$2 FOR UPDATE',[familyId,challengeId])).rows[0];
   if(!record||record.consumed_at!=null)denied();
   const challenge=storedChallenge(row,record,this.environment,this.audience);
   const now=this.clock();
   verifyResumeProof({challenge,signature,spki:Buffer.from(row.public_key_spki).toString('base64url'),
    fingerprint:row.key_fingerprint,secret,expectedDigest:row.resume_digest,now});
   const result=await c.query(`UPDATE p22_stage26.iam_resume_challenges SET consumed_at=$3
    WHERE family_id=$1 AND challenge_id=$2 AND consumed_at IS NULL
    AND created_at<=$3 AND expires_at>$3 RETURNING challenge_id`,[familyId,challengeId,now]);
   if(result.rows.length!==1)denied();
   // Both the challenge consume and the new session commit atomically.
   const session=await insertBoundAccess(c,{uid:row.uid,iid:row.iid,product:row.product,familyId:row.family_id,
    roleVersion:row.role_version,installationGeneration:row.installation_generation,requestId:challengeId,now});
   if(this.assertAccess!==null)session.identity=await this.assertAccess(c,session);
   return session;
  });
 }
}
