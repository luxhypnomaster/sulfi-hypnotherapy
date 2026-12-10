import {digest} from '../../core/contracts.mjs';
const prefix='iam:pending-enrollment:';
const err=code=>{const e=Error(code);e.code=code;e.status=503;throw e;};
const opaque=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{43}$/.test(x);
const exact=(v,k)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.hasOwn(v,x));
const equal=(a,b)=>digest(a)===digest(b);
// Existing receipts table. Inputs only from EnrollmentRepository after
// Google, PoP, current Android attestation and local revision checks.
// No raw idToken, resume secret, signature or attestation chain.
export function createPendingEnrollment({repository,clock=()=>Date.now()}){
 if(typeof repository?.transaction!=='function')err('IAM_PENDING_CONFIG');
 const fields=['challengeId','issuer','subject','existingUid','product','iid','publicKeySpki','keyFingerprint','evidence'];
 function check(row){
  const p=row?.payload;
  if(!exact(p,['version','state','offer','observedAt','expiresAt'])||p.version!==1||
   !['PENDING','SUBMITTING','SUBMITTED'].includes(p.state)||!exact(p.offer,fields)||
   !opaque(p.offer.challengeId)||row.fingerprint!==digest(p)||!Number.isSafeInteger(p.observedAt)||
   p.expiresAt!==p.observedAt+86400000)err('IAM_PENDING_INVALID');
  return p;
 }
 async function store(binding,c){
  if(binding?.purpose!=='REGISTER'||!opaque(binding.challengeId)||typeof c?.query!=='function')err('IAM_PENDING_INVALID');
  const offer=Object.fromEntries(fields.map(k=>[k,binding[k]]));
  const key=prefix+offer.challengeId;
  const rows=(await c.query("SELECT key,fingerprint,payload FROM p22_stage26.receipts WHERE left(key,$1)=$2 ORDER BY key FOR UPDATE",[prefix.length,prefix])).rows;
  for(const row of rows){
   const p=check(row);
   if(row.key===key){
    if(!equal(p.offer,offer)||p.expiresAt<=clock())err('IAM_PENDING_CONFLICT');
    return;
   }
   if(p.offer.iid===offer.iid&&p.expiresAt>clock())err('IAM_PENDING_CONFLICT');
  }
  if(rows.filter(row=>{const p=check(row);return p.state!=='SUBMITTED'&&p.expiresAt>clock();}).length>=4)err('IAM_PENDING_CAPACITY');
  const observedAt=clock(),p={version:1,state:'PENDING',offer,observedAt,expiresAt:observedAt+86400000};
  await c.query('INSERT INTO p22_stage26.receipts(key,fingerprint,payload) VALUES($1,$2,$3)',[key,digest(p),p]);
 }
 async function list({firstOwnerSubject=null}={}){
  return repository.transaction(async c=>{
   const rows=(await c.query("SELECT key,fingerprint,payload FROM p22_stage26.receipts WHERE left(key,$1)=$2 ORDER BY key",[prefix.length,prefix])).rows;
   return rows.map(check).filter(p=>p.expiresAt>clock()&&p.state!=='SUBMITTED'&&
     (firstOwnerSubject===null||p.offer.product==='MASTER'&&p.offer.issuer==='https://accounts.google.com'&&p.offer.subject===firstOwnerSubject))
    .map(p=>({offerId:p.offer.challengeId,product:p.offer.product,state:p.state,expiresAt:p.expiresAt}));
  });
 }
 async function transition(offerId,from,to,product=null){
  if(!opaque(offerId))err('IAM_PENDING_INVALID');
  return repository.transaction(async c=>{
   const key=prefix+offerId;
   const rows=(await c.query('SELECT fingerprint,payload FROM p22_stage26.receipts WHERE key=$1 FOR UPDATE',[key])).rows;
   if(rows.length!==1)err('IAM_PENDING_INVALID');
   const p=check(rows[0]);
   if(p.state!==from||p.expiresAt<=clock()||p.offer.challengeId!==offerId||product!==null&&p.offer.product!==product)err('IAM_PENDING_CONFLICT');
   const next={...p,state:to};
   const r=await c.query('UPDATE p22_stage26.receipts SET fingerprint=$2,payload=$3 WHERE key=$1 RETURNING fingerprint',[key,digest(next),next]);
   if(r.rows.length!==1||r.rows[0].fingerprint!==digest(next))err('IAM_PENDING_WRITE_UNKNOWN');
   return p.offer;
  });
 }
 return Object.freeze({store,list,begin:(offerId,product=null)=>transition(offerId,'PENDING','SUBMITTING',product),
  submitted:offerId=>transition(offerId,'SUBMITTING','SUBMITTED')});
}
