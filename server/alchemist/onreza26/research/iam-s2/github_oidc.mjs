import {createPublicKey,verify} from 'node:crypto';
import {wire} from './node_verifier.mjs';
const fail=code=>{throw Object.assign(Error(code),{code});};
const check=(v,c)=>{if(!v)fail(c);};
const issuer='https://token.actions.githubusercontent.com';
const keyUrl=issuer+'/.well-known/jwks';
const id=v=>typeof v==='string'&&/^[A-Za-z0-9_.-]{1,128}$/.test(v);
const num=v=>typeof v==='string'&&/^[1-9][0-9]{0,19}$/.test(v);
const hex=(v,n)=>typeof v==='string'&&v.length===n&&/^[0-9a-f]+$/.test(v);
const obj=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const b64=v=>typeof v==='string'&&/^[A-Za-z0-9_-]+$/.test(v);
const nowSec=()=>Math.floor(Date.now()/1000);
function decodePart(s){
 check(b64(s),'S2_OIDC_FORMAT');const b=Buffer.from(s,'base64url');
 check(b.toString('base64url')===s,'S2_OIDC_FORMAT');
 return b;
}
function jsonPart(s){
 try{const x=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(decodePart(s)));check(obj(x),'S2_OIDC_FORMAT');return x;}catch{fail('S2_OIDC_FORMAT');}
}
// Only GitHub's fixed issuer key endpoint. The transport is a protected
// dependency, not supplied by the token. No header jku/x5u or discovery redirects.
export function createOidcKeys({transport,clock=nowSec}){
 check(typeof transport==='function'&&typeof clock==='function','S2_OIDC_CONFIG');
 let cache=null,pending=null;
 async function refresh(){
  let r;try{r=await transport({url:keyUrl,method:'GET',redirect:'error',timeoutMs:10000,maxBytes:131072});}catch{fail('S2_OIDC_KEYS');}
  check(r?.status===200&&typeof r.body==='string'&&Buffer.byteLength(r.body)<=131072,'S2_OIDC_KEYS');
  let data;try{data=JSON.parse(r.body);}catch{fail('S2_OIDC_KEYS');}
  check(Array.isArray(data?.keys)&&data.keys.length>0&&data.keys.length<=32,'S2_OIDC_KEYS');
  const keys=new Map();
  for(const k of data.keys){
   check(id(k?.kid)&&!keys.has(k.kid)&&k.kty==='RSA'&&(k.alg===undefined||k.alg==='RS256')&&(k.use===undefined||k.use==='sig')&&b64(k.n)&&b64(k.e),'S2_OIDC_KEYS');
   let key;try{key=createPublicKey({key:{kty:'RSA',n:k.n,e:k.e},format:'jwk'});}catch{fail('S2_OIDC_KEYS');}
   check([2048,3072,4096].includes(key.asymmetricKeyDetails.modulusLength)&&key.asymmetricKeyDetails.publicExponent===65537n,'S2_OIDC_KEYS');
   keys.set(k.kid,key);
  }
  // Conservative candidate cap; do not extend provider no-cache/max-age.
  const cc=String(r.cacheControl??'');
  const age=r.age===undefined?0:Number(r.age);
  const max=Number(/(?:^|,)\s*max-age=(\d+)(?:,|$)/i.exec(cc)?.[1]??0);
  check(Number.isSafeInteger(age)&&age>=0&&Number.isSafeInteger(max),'S2_OIDC_KEYS');
  const ttl=/\b(?:no-cache|no-store)\b/i.test(cc)?0:Math.max(0,Math.min(300,max-age));
  const at=clock();
  check(Number.isSafeInteger(at)&&at>=0,'S2_OIDC_KEYS');
  cache={keys,at,until:at+ttl};
  return cache;
 }
 return Object.freeze({async get(kid){
  check(id(kid),'S2_OIDC_KID');const now=clock();
  if(cache&&now>=cache.at&&now<cache.until&&cache.keys.has(kid))return cache.keys.get(kid);
  // Unknown key: refresh once. Never accept unknown/stale fallback.
  if(!pending)pending=refresh().finally(()=>{pending=null;});
  const fresh=await pending;check(fresh.keys.has(kid),'S2_OIDC_KID');return fresh.keys.get(kid);
 }});
}
// Audience commits to a receiver-generated one-use challenge plus exact signed
// envelope/payload, request, approved run attempt and job. Does not mint S2
// authority. Caller must obtain these fields from protected admission state.
export function callbackAudience(binding){
 check(binding?.environment==='synthetic-i1'&&binding.purpose==='SYNTHETIC_I1'&&
  ['TEST_ACK','TEST_FINAL','TEST_STATUS'].includes(binding.messageType)&&
  [binding.requestId,binding.operationId,binding.testId,binding.challenge].every(id)&&
  [binding.envelopeDigest,binding.payloadDigest].every(v=>hex(v,64))&&
  [binding.runId,binding.runAttempt,binding.jobId].every(num)&&hex(binding.challenge,64),'S2_OIDC_BINDING');
 return 'alchemic-s2-i1-'+wire.digest(['GITHUB_CALLBACK',1,binding.environment,binding.purpose,binding.messageType,binding.requestId,binding.operationId,binding.testId,binding.challenge,binding.envelopeDigest,binding.payloadDigest,binding.runId,binding.runAttempt,binding.jobId]);
}
export function createOidcVerifier({keys,resolveCurrentJob,clock=nowSec}){
 check(typeof keys?.get==='function'&&typeof resolveCurrentJob==='function'&&typeof clock==='function','S2_OIDC_CONFIG');
 return Object.freeze({async verify(token,binding){
  // Snapshot trusted admission dimensions before any async key/job lookup.
  binding=structuredClone(binding);
  const expected=callbackAudience(binding);
  const e=binding.executor;
  check(obj(e)&&num(e.repositoryId)&&hex(e.workflowSha,40)&&hex(e.sourceSha,40)&&id(e.jobRef)&&
   typeof binding.repository==='string'&&/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(binding.repository)&&
   typeof binding.subject==='string'&&binding.subject.length<=512&&typeof e.workflowRef==='string'&&/^\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml$/.test(e.workflowRef)&&typeof e.ref==='string'&&e.ref.startsWith('refs/heads/'),'S2_OIDC_BINDING');
  check(typeof token==='string'&&token.length<=32768,'S2_OIDC_FORMAT');
  const parts=token.split('.');check(parts.length===3,'S2_OIDC_FORMAT');
  const [h,p,s]=parts,header=jsonPart(h),claims=jsonPart(p),sig=decodePart(s);
  check(header.alg==='RS256'&&id(header.kid)&&(header.typ===undefined||header.typ==='JWT')&&Object.keys(header).every(k=>['alg','kid','typ','x5t','x5t#S256'].includes(k)),'S2_OIDC_HEADER');
  const key=await keys.get(header.kid);
  check(key?.asymmetricKeyType==='rsa'&&sig.length===key.asymmetricKeyDetails.modulusLength/8&&verify('RSA-SHA256',Buffer.from(h+'.'+p),key,sig),'S2_OIDC_SIGNATURE');
  const now=clock();
  check([now,claims.iat,claims.nbf,claims.exp].every(Number.isSafeInteger)&&claims.iat<=now&&claims.nbf<=now&&now<claims.exp&&claims.exp>claims.iat&&claims.exp-claims.iat<=600&&now-claims.iat<=300&&id(claims.jti),'S2_OIDC_FRESHNESS');
  check(claims.iss===issuer&&claims.aud===expected&&claims.sub===binding.subject&&claims.repository_id===e.repositoryId&&claims.repository===binding.repository&&
   claims.ref===e.ref&&claims.sha===e.sourceSha&&claims.workflow_sha===e.workflowSha&&claims.workflow_ref===binding.repository+'/'+e.workflowRef+'@'+e.ref&&
   claims.run_id===binding.runId&&claims.run_attempt===binding.runAttempt&&claims.event_name==='workflow_dispatch'&&
   claims.job_workflow_ref===undefined&&claims.job_workflow_sha===undefined,'S2_OIDC_CLAIMS');
  // OIDC has no independently sufficient job-ID proof. Trusted resolver must
  // read current GitHub run/job metadata and match exact approved job/run.
  let job;try{job=await resolveCurrentJob({repositoryId:e.repositoryId,runId:binding.runId,runAttempt:binding.runAttempt,jobId:binding.jobId,jobRef:e.jobRef,workflowSha:e.workflowSha,sourceSha:e.sourceSha,ref:e.ref,workflowRef:e.workflowRef});}catch{fail('S2_OIDC_JOB');}
  const finished=clock();
  // A matching job record alone cannot prove which job requested the OIDC
  // token. Require independently reviewed immutable single-job workflow and
  // exclusive OIDC permission; an actual provider-backed resolver is OPEN.
  check(job?.status==='VERIFIED_CURRENT'&&job.isolatedWorkflowVerified===true&&job.exclusiveOidcJob===true&&job.workflowJobCount===1&&job.repositoryId===e.repositoryId&&job.runId===binding.runId&&job.runAttempt===binding.runAttempt&&job.jobId===binding.jobId&&job.jobRef===e.jobRef&&job.workflowSha===e.workflowSha&&job.sourceSha===e.sourceSha&&job.ref===e.ref&&job.workflowRef===e.workflowRef&&
   Number.isSafeInteger(job.observedAt)&&job.observedAt<=finished&&finished-job.observedAt<=30&&finished<claims.exp,'S2_OIDC_JOB');
  return Object.freeze({status:'IDENTITY_VERIFIED_NOT_ADMITTED',issuer,jti:claims.jti,audience:expected,repositoryId:e.repositoryId,runId:binding.runId,runAttempt:binding.runAttempt,jobId:binding.jobId,envelopeDigest:binding.envelopeDigest,payloadDigest:binding.payloadDigest,challenge:binding.challenge,expiresAt:claims.exp});
 }});
}
