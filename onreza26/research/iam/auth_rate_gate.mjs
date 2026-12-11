import {createHmac} from 'node:crypto';
const actions=new Set(['ENROLL_ISSUE','ENROLL_COMPLETE','RESUME_ISSUE','RESUME_COMPLETE','STEPUP_ISSUE','STEPUP_COMPLETE']);
const valid=n=>Number.isSafeInteger(n)&&n>0&&n<=100000;
export class AuthRateGate {
 constructor(repository,{key,policies,clock=()=>Math.floor(Date.now()/1000)}){
  if(!Buffer.isBuffer(key)||key.length<32||!policies||!Object.keys(policies).length)throw Error('IAM_RATE_POLICY_REQUIRED');
  for(const [action,p] of Object.entries(policies)){
   if(!actions.has(action)||!valid(p?.perPeer)||!valid(p?.global)||p.global<p.perPeer||
      !Number.isSafeInteger(p.windowSec)||p.windowSec<10||p.windowSec>3600)throw Error('IAM_RATE_POLICY_REQUIRED');
  }
  Object.assign(this,{repository,key:Buffer.from(key),policies:Object.fromEntries(Object.entries(policies).map(([k,v])=>[k,Object.freeze({...v})])),clock});
 }
 bucket(action,kind,value){
  return createHmac('sha256',this.key).update(JSON.stringify(['IAM_RATE_V1',action,kind,value])).digest('hex');
 }
 // trustedPeer must be derived by the actual server from validated ingress
 // metadata; never trust a body parameter or unvalidated forwarded header.
 // Denial is returned, not thrown, so attempts remain counted on rejected auth.
 async admit(action,trustedPeer){
  if(!actions.has(action)||typeof trustedPeer!=='string'||trustedPeer.length<1||trustedPeer.length>256)return false;
  const p=this.policies[action];if(!p)return false;
  const now=this.clock();if(!Number.isSafeInteger(now)||now<0)return false;
  const start=Math.floor(now/p.windowSec)*p.windowSec;
  return this.repository.transaction(async c=>{
   const take=async(bucket,max)=>{
    const {rows}=await c.query(`INSERT INTO p22_stage26.iam_rate_windows(action,bucket_hash,window_start,attempts)
     VALUES($1,$2,$3,1) ON CONFLICT(action,bucket_hash) DO UPDATE SET window_start=excluded.window_start,
      attempts=CASE WHEN iam_rate_windows.window_start=excluded.window_start THEN iam_rate_windows.attempts+1 ELSE 1 END
     WHERE iam_rate_windows.window_start<excluded.window_start OR
      (iam_rate_windows.window_start=excluded.window_start AND iam_rate_windows.attempts<$4)
     RETURNING attempts`,[action,bucket,start,max]);
    return rows.length===1;
   };
   // Global bound before allocating a peer row. Only on authentication activity.
   const global=this.bucket(action,'global','');
   if(!await take(global,p.global))return false;
   // At most the current and previous windows; no idle polling/cleanup.
   await c.query('DELETE FROM p22_stage26.iam_rate_windows WHERE action=$1 AND window_start<$2',[action,start-p.windowSec]);
   return take(this.bucket(action,'peer',trustedPeer),p.perPeer);
  });
 }
}
