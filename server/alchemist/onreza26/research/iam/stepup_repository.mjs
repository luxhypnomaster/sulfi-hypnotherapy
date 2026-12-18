import {createHash,verify} from 'node:crypto';
import {digest} from '../../core/contracts.mjs';
import {opaqueProof,parseInstallationKey} from './resume_crypto.mjs';
import {assertBoundSession} from './bound_session.mjs';
const S='p22_stage26.';
const deny=()=>{const e=new Error('IAM_STEP_UP_REQUIRED');e.code='IAM_STEP_UP_REQUIRED';e.status=403;throw e;};
const id=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
const hash=v=>createHash('sha256').update(v).digest('hex');
const opaque=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{43}$/.test(v)&&Buffer.from(v,'base64url').toString('base64url')===v;
const sha=v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);
const one=async(c,sql,args)=>(await c.query(sql,args)).rows[0];
function actionDigest(action){
 if(!action||typeof action!=='object'||Array.isArray(action))deny();
 const canonical=JSON.stringify(action);if(typeof canonical!=='string'||canonical.length>8192)deny();
 return digest(action);
}
function transcript(ch){
 if(!ch||![ch.sid,ch.uid,ch.iid,ch.environment,ch.audience].every(id)||!opaque(ch.challengeId)||!opaque(ch.nonce)||
    !sha(ch.actionHash)||!Number.isSafeInteger(ch.createdAt)||ch.createdAt<0||
    !Number.isSafeInteger(ch.expiresAt)||ch.expiresAt<=ch.createdAt||ch.expiresAt-ch.createdAt>180)deny();
 return ['P22_STEPUP_V1',ch.environment,ch.audience,ch.challengeId,ch.nonce,ch.sid,ch.uid,ch.iid,ch.actionHash,ch.createdAt,ch.expiresAt];
}
// Only explicitly admitted business actions use device-only proof.
const devicePaths=new Set([
 'catalog/publish-committed','catalog/metadata-apply','catalog/metadata-batch-apply',
 'course/publish','course/publish-v2','content/v2/upload-plan','content/v2/prepare',
 'content/v2/publish','admin/catalog-rebuild','admin/catalog-integrity',
 'admin/incident-ack','admin/contact-ack','ratings/v1/epoch',
 'transfer/admit','transfer/finish-package'
].map(p=>'/_iam/r1/p22/'+p));
export function deviceProofAllowed(action){
 return action?.operation==='P22_PROTECTED' && devicePaths.has(action.path) &&
  sha(action.requestHash) && Object.keys(action).length===3;
}
export function deviceProofBytes(ch){
 return Buffer.from(JSON.stringify(['P22_DEVICE_PROOF_V1',...transcript(ch).slice(1)]),'utf8');
}
export function stepUpNonce(ch){
 return createHash('sha256').update(JSON.stringify(['P22_STEPUP_GOOGLE_V1',...transcript(ch)])).digest('base64url');
}
export function stepUpProofBytes(ch,idToken){
 if(typeof idToken!=='string'||idToken.length>16384||!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(idToken))deny();
 return Buffer.from(JSON.stringify([...transcript(ch),hash(idToken)]),'utf8');
}
function challenge(row,claims,environment,audience,actionHash,now){
 if(!row||row.consumed_at!=null||row.environment!==environment||row.audience!==audience||row.sid!==claims.sid||
    row.action_hash!==actionHash||Number(row.created_at)>now||Number(row.expires_at)<=now)deny();
 const ch={challengeId:row.challenge_id,nonce:row.nonce,sid:row.sid,uid:claims.sub,iid:claims.iid,
  actionHash,environment,audience,createdAt:Number(row.created_at),expiresAt:Number(row.expires_at)};
 transcript(ch);return ch;
}
function google(g,nonce,audience,subject,now){
 if(!g||g.iss!=='https://accounts.google.com'||g.aud!==audience||g.sub!==subject||g.nonce!==nonce||
    g.emailVerified!==true||!Number.isSafeInteger(g.exp)||g.exp<=now||!Number.isSafeInteger(g.iat)||
    g.iat>now+60||g.exp<=g.iat||g.exp-g.iat>3700)deny();
}
async function ownerKey(c,claims){
 const row=await one(c,`SELECT i.public_key_spki,i.key_fingerprint,a.subject,a.issuer
 FROM p22_stage26.iam_installation_identity i JOIN p22_stage26.identities a ON a.uid=$2
 WHERE i.iid=$1 FOR SHARE OF i,a`,[claims.iid,claims.sub]);
 if(!row||row.issuer!=='https://accounts.google.com')deny();
 return row;
}
function checkSignature(row,ch,idToken,signature,device=false){
 if(typeof signature!=='string'||signature.length>108||!/^[A-Za-z0-9_-]+$/.test(signature))deny();
 const bytes=Buffer.from(signature,'base64url');
 const {key,fingerprint}=parseInstallationKey(Buffer.from(row.public_key_spki).toString('base64url'));
 if(fingerprint!==row.key_fingerprint||bytes.length<8||bytes.length>80||bytes.toString('base64url')!==signature||
    !verify('sha256',device?deviceProofBytes(ch):stepUpProofBytes(ch,idToken),{key,dsaEncoding:'der'},bytes))deny();
}
// Isolated implementation. Actual critical-operation policy must select which
// actions require this proof and any additional MFA/user-presence requirements.
export class StepUpRepository {
 constructor(repository,{environment,audience,googleAudience,verifyGoogle,admitAttempt,assertCurrentBuildPolicy=null,clock=()=>Math.floor(Date.now()/1000)}){
  if(!id(environment)||!id(audience)||typeof googleAudience!=='string'||!googleAudience||
     typeof verifyGoogle!=='function'||typeof admitAttempt!=='function')throw Error('IAM_STEPUP_ADAPTERS_REQUIRED');
  if(assertCurrentBuildPolicy!==null&&typeof assertCurrentBuildPolicy!=='function')throw Error('IAM_BUILD_POLICY_INVALID');
  Object.assign(this,{repository,environment,audience,googleAudience,verifyGoogle,admitAttempt,clock,assertCurrentBuildPolicy});
 }
 async issue(claims,action){
  const actionHash=actionDigest(action);
  if(await this.admitAttempt({phase:'issue',sid:claims?.sid})!==true)deny();
  return this.repository.transaction(async c=>{
   const now=this.clock();
   if((await assertBoundSession(c,claims,now,{assertCurrentBuildPolicy:this.assertCurrentBuildPolicy})).product!=='MASTER')deny();
   const s=await one(c,'SELECT expires_at FROM '+S+'sessions WHERE sid=$1',[claims.sid]);
   const expiresAt=Math.min(now+180,Number(s.expires_at));
   if(expiresAt<=now)deny();
   const row=await one(c,'SELECT * FROM '+S+'iam_stepup_challenges WHERE sid=$1 FOR UPDATE',[claims.sid]);
   if(row&&row.consumed_at==null&&row.action_hash===actionHash&&row.environment===this.environment&&row.audience===this.audience&&
      Number(row.created_at)<=now&&Number(row.expires_at)>now){
    const ch=challenge(row,claims,this.environment,this.audience,actionHash,now);
    return {...ch,googleNonce:stepUpNonce(ch),...(deviceProofAllowed(action)?{deviceProof:true}:{})};
   }
   const ch={challengeId:opaqueProof(),nonce:opaqueProof(),sid:claims.sid,uid:claims.sub,iid:claims.iid,actionHash,
    environment:this.environment,audience:this.audience,createdAt:now,expiresAt};
   await c.query(`INSERT INTO p22_stage26.iam_stepup_challenges
    (challenge_id,sid,action_hash,nonce,environment,audience,created_at,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)
    ON CONFLICT(sid) DO UPDATE SET challenge_id=excluded.challenge_id,action_hash=excluded.action_hash,nonce=excluded.nonce,
     environment=excluded.environment,audience=excluded.audience,created_at=excluded.created_at,expires_at=excluded.expires_at,consumed_at=NULL`,
    [ch.challengeId,ch.sid,ch.actionHash,ch.nonce,ch.environment,ch.audience,ch.createdAt,ch.expiresAt]);
   return {...ch,googleNonce:stepUpNonce(ch),...(deviceProofAllowed(action)?{deviceProof:true}:{})};
  });
 }
 // Verify Google outside the mutation transaction. Returns a trusted internal
 // closure that consumes exactly this proof within the real mutation transaction.
 // Do not serialize or accept this closure from a client.
 async prepare(claims,action,{challengeId,idToken,signature}){
  const device=idToken===undefined;
  if(device&&!deviceProofAllowed(action))deny();
  if(!opaque(challengeId)||await this.admitAttempt({phase:'complete',sid:claims?.sid})!==true)deny();
  const actionHash=actionDigest(action);
  const loaded=await this.repository.transaction(async c=>{
   const now=this.clock();
   if((await assertBoundSession(c,claims,now,{assertCurrentBuildPolicy:this.assertCurrentBuildPolicy})).product!=='MASTER')deny();
   const row=await one(c,'SELECT * FROM '+S+'iam_stepup_challenges WHERE challenge_id=$1',[challengeId]);
   const ch=challenge(row,claims,this.environment,this.audience,actionHash,now);
   const key=await ownerKey(c,claims);checkSignature(key,ch,idToken,signature,device);return {ch,subject:key.subject};
  });
  const nonce=stepUpNonce(loaded.ch);
  const identity=device?null:await this.verifyGoogle({idToken,expectedNonce:nonce,audience:this.googleAudience});
  if(!device)google(identity,nonce,this.googleAudience,loaded.subject,this.clock());
  return async(c,currentClaims,currentAction)=>{
   const now=this.clock();
   if(currentClaims.sid!==claims.sid||currentClaims.sub!==claims.sub||currentClaims.iid!==claims.iid||
      currentClaims.rv!==claims.rv||actionDigest(currentAction)!==actionHash||
      (await assertBoundSession(c,currentClaims,now,{assertCurrentBuildPolicy:this.assertCurrentBuildPolicy})).product!=='MASTER')deny();
   const row=await one(c,'SELECT * FROM '+S+'iam_stepup_challenges WHERE challenge_id=$1 FOR UPDATE',[challengeId]);
   const ch=challenge(row,currentClaims,this.environment,this.audience,actionHash,now);
   if(JSON.stringify(transcript(ch))!==JSON.stringify(transcript(loaded.ch)))deny();
   const key=await ownerKey(c,currentClaims);
   if(!device)google(identity,nonce,this.googleAudience,key.subject,now);
   checkSignature(key,ch,idToken,signature,device);
   const result=await c.query(`UPDATE p22_stage26.iam_stepup_challenges SET consumed_at=$2
    WHERE challenge_id=$1 AND consumed_at IS NULL AND created_at<=$2 AND expires_at>$2 RETURNING challenge_id`,[challengeId,now]);
   if(result.rows.length!==1)deny();
   return true;
  };
 }
}
