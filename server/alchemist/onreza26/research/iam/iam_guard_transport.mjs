import {constants,createHash,createHmac,randomBytes,verify} from 'node:crypto';
import {guardTarget,guardReadRequest,guardRequestMessage,guardReplyMessage,guardRequestEnvelope,guardReplyEnvelope} from './iam_guard_wire.mjs';

const fail=code=>{throw Error(code)};
const hash=v=>createHash('sha256').update(v,'utf8').digest('hex');
const nowValid=v=>Number.isSafeInteger(v)&&v>=0;
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const MAX_REPLY=16384, WINDOW=15000, SKEW=5000;
async function bodyText(res){
 let n=0;const chunks=[];
 if(!res?.body||typeof res.body[Symbol.asyncIterator]!=='function')fail('IAM_GUARD_RESPONSE');
 for await(const p of res.body){
  if(!(p instanceof Uint8Array))fail('IAM_GUARD_RESPONSE');
  n+=p.byteLength;if(n>MAX_REPLY)fail('IAM_GUARD_RESPONSE_SIZE');chunks.push(Buffer.from(p));
 }
 return new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));
}
// Candidate transport only. No default endpoint/request/keys; no host wiring.
// Authenticated summary is never a grant or replacement for verifyCurrent.
// All errors are HOLD for the future caller; no retry or cached success.
export function createIamGuardReadTransport({enabled=false,target,keyId,requestKey,responseKeyId,responsePublicKey,request,clock=()=>Date.now()}={}){
 if(enabled!==true)return Object.freeze({readFloor:async()=>fail('IAM_GUARD_DISABLED')});
 const pinned=Object.freeze(guardTarget(target));
 if(typeof keyId!=='string'||!/^[A-Za-z0-9_-]{1,256}$/.test(keyId)||
  typeof responseKeyId!=='string'||!/^[A-Za-z0-9_-]{1,256}$/.test(responseKeyId)||
  requestKey?.type!=='secret'||requestKey.symmetricKeySize!==32||
  responsePublicKey?.type!=='public'||responsePublicKey.asymmetricKeyType!=='rsa'||
  ![2048,3072,4096].includes(responsePublicKey.asymmetricKeyDetails?.modulusLength)||
  typeof request!=='function'||typeof clock!=='function')fail('IAM_GUARD_CONFIG');
 const endpoint='https://script.google.com/macros/s/'+pinned.deploymentId+'/exec';
 async function readFloor(){
  try{
   const sentAt=clock();if(!nowValid(sentAt))fail('IAM_GUARD_CLOCK');
   const req=guardReadRequest({version:1,target:pinned,keyId,operation:'READ_FLOOR',nonce:randomBytes(32).toString('hex'),issuedAt:sentAt});
   const message=guardRequestMessage(req),requestDigest=hash(message);
   const mac=createHmac('sha256',requestKey).update(message,'utf8').digest('base64url');
   const envelope=JSON.stringify(guardRequestEnvelope({request:req,mac}));
   const signal=AbortSignal.timeout(WINDOW);
   let res=await request(endpoint,{method:'POST',headers:{'Content-Type':'application/json','Cache-Control':'no-store'},body:envelope,redirect:'manual',signal});
   if([302,303].includes(res?.status)){
    const location=res.headers?.get('location');
    if(typeof location!=='string'||location.length>4096)fail('IAM_GUARD_REDIRECT');
    const url=new URL(location);
    if(url.protocol!=='https:'||url.hostname!=='script.googleusercontent.com'||url.port||url.username||url.password||url.hash||url.pathname!=='/macros/echo')fail('IAM_GUARD_REDIRECT');
    // ContentService one-time response retrieval only. No credentials,
    // POST body, authorization header, further redirect or mutation retry.
    res=await request(url.href,{method:'GET',headers:{'Cache-Control':'no-store'},redirect:'manual',signal});
   }
   if(res?.status!==200)fail('IAM_GUARD_HTTP');
   const raw=await bodyText(res),out=guardReplyEnvelope(JSON.parse(raw));
   if(raw!==JSON.stringify(out))fail('IAM_GUARD_NONCANONICAL');
   const r=out.reply,at=clock();
   if(!nowValid(at)||at<sentAt||at-sentAt>WINDOW||r.issuedAt<sentAt-SKEW||r.issuedAt>at+SKEW||
    !same(r.target,pinned)||r.responseKeyId!==responseKeyId||r.nonce!==req.nonce||r.requestDigest!==requestDigest)fail('IAM_GUARD_REPLY_BINDING');
   const sig=Buffer.from(out.signature,'base64url');
   if(sig.toString('base64url')!==out.signature||sig.length!==responsePublicKey.asymmetricKeyDetails.modulusLength/8||
    !verify('RSA-SHA256',Buffer.from(guardReplyMessage(r),'utf8'),{key:responsePublicKey,padding:constants.RSA_PKCS1_PADDING},sig))fail('IAM_GUARD_SIGNATURE');
   // Explicitly NOT authority. Never convert this into a boolean ALLOW;
   // semantic current proof, independent preimage and effect fence remain HOLD.
   return Object.freeze({status:'SIGNED_SUMMARY_NOT_AUTHORIZED',target:pinned,floor:Object.freeze(r.floor)});
  }catch{fail('IAM_GUARD_READ_HOLD');}
 }
 return Object.freeze({readFloor});
}
