import {spawn} from 'node:child_process';
import {isAbsolute} from 'node:path';
import {enrollmentDenied as deny} from './enrollment_crypto.mjs';
const statusUrl='https://android.googleapis.com/attestation/status';
const unavailable=()=>{const e=new Error('IAM_ATTESTATION_UNAVAILABLE');e.code='IAM_ATTESTATION_UNAVAILABLE';e.status=503;throw e;};
const serial=v=>typeof v==='string'&&/^[a-f1-9][a-f0-9]{0,127}$/.test(v);
const maxStatusBytes=4*1024*1024;
// Single-flight, bounded, demand-driven fetch. Expired cache is never a
// successful verification. TLS endpoint is fixed; redirects are refused.
export class AndroidRevocations {
 #cached=null;
 #pending=null;
 constructor({fetcher=globalThis.fetch,clock=()=>Date.now()}={}){
  if(typeof fetcher!=='function'||typeof clock!=='function')throw Error('IAM_REVOCATION_ADAPTER_REQUIRED');
  Object.assign(this,{fetcher,clock});
 }
 async current(){
  const now=this.clock();
  if(!Number.isSafeInteger(now)||now<0)unavailable();
  if(this.#cached&&now>=this.#cached.fetchedAt&&now<this.#cached.until)return [...this.#cached.serials];
  if(!this.#pending)this.#pending=this.#refresh().finally(()=>{this.#pending=null;});
  return [...await this.#pending];
 }
 async #refresh(){
  const started=this.clock();
  try{
   const r=await this.fetcher(statusUrl,{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10000),headers:{Accept:'application/json'}});
   if(!r.ok||!r.body)unavailable();
   const cache=r.headers.get('cache-control')??'';
   const ttl=Number(/(?:^|,)\s*max-age=(\d+)(?:\s*,|$)/i.exec(cache)?.[1]??0);
   const age=Number(r.headers.get('age')??0);
   if(!Number.isSafeInteger(ttl)||!Number.isSafeInteger(age)||age<0)unavailable();
   const chunks=[];let n=0;
   for await(const chunk of r.body){n+=chunk.byteLength;if(n>maxStatusBytes)unavailable();chunks.push(Buffer.from(chunk));}
   const data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
   if(!data||Object.keys(data).length!==1||!data.entries||typeof data.entries!=='object'||Array.isArray(data.entries))unavailable();
   const entries=Object.entries(data.entries);
   if(entries.length>50000||entries.some(([s,v])=>!serial(s)||!v||!['REVOKED','SUSPENDED'].includes(v.status)))unavailable();
   // Conservatively deny suspended and revoked entries even if their optional
   // expires date is old. Google can remove them from the current status list.
   const serials=Object.freeze(entries.map(([s])=>s));
   const finished=this.clock();
   if(!Number.isSafeInteger(finished)||finished<started)unavailable();
   const until=started+Math.max(0,Math.min(86400,ttl-age))*1000;
   // An uncached response may be used for this verification, not reused.
   if(ttl>age&&finished>=until)unavailable();
   this.#cached={serials,fetchedAt:finished,until:/\b(?:no-cache|no-store)\b/i.test(cache)?finished:until};
   return serials;
  }catch{unavailable();}
 }
}
const base64=v=>typeof v==='string'&&v.length>=4&&v.length<=16384&&/^[A-Za-z0-9+/]+={0,2}$/.test(v)&&Buffer.from(v,'base64').toString('base64')===v;
function chain(input){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length!==1||!Array.isArray(input.certificates)||
    input.certificates.length<3||input.certificates.length>8||input.certificates.some(v=>!base64(v))||
    new Set(input.certificates).size!==input.certificates.length||input.certificates.reduce((n,v)=>n+v.length,0)>96000)deny();
 return [...input.certificates];
}
// Dedicated local JVM subprocess, not a new server. No shell, no request
// arguments on command line, no inherited provider secrets, no raw logs.
// The reviewed immutable bundle must be installed by trusted deployment;
// user input never selects executable, classpath, roots, clock or policy.
export function createLocalAttestationRunner({javaPath,classpath,timeoutMs=12000}){
 if(!isAbsolute(javaPath??'')||!isAbsolute(classpath??'')||!Number.isSafeInteger(timeoutMs)||timeoutMs<1000||timeoutMs>30000)
  throw Error('IAM_LOCAL_VERIFIER_CONFIG_REQUIRED');
 let running=false;
 return async input=>{
  if(running)unavailable();
  const payload=JSON.stringify(input);
  if(Buffer.byteLength(payload)>2*1024*1024)unavailable();
  running=true;
  try{
   return await new Promise((resolve,reject)=>{
    const child=spawn(javaPath,['-Xms16m','-Xmx96m','-XX:ActiveProcessorCount=1','-cp',classpath,'alchemist.iam.AttestationCli'],
     {shell:false,stdio:['pipe','pipe','ignore'],env:{LANG:'C.UTF-8'}});
    let n=0;const chunks=[];let failed=false;
    const stop=()=>{failed=true;child.kill('SIGKILL');};
    const timer=setTimeout(stop,timeoutMs);
    child.stdout.on('data',chunk=>{n+=chunk.length;if(n>8192)stop();else chunks.push(chunk);});
    child.stdin.on('error',()=>stop());
    child.once('error',()=>{clearTimeout(timer);reject(Error('IAM_ATTESTATION_PROCESS_FAILED'));});
    child.once('close',code=>{
     clearTimeout(timer);
     if(failed||code!==0){reject(Error('IAM_ATTESTATION_PROCESS_FAILED'));return;}
     try{resolve(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))));}
     catch{reject(Error('IAM_ATTESTATION_PROCESS_FAILED'));}
    });
    child.stdin.end(payload);
   });
  }catch{unavailable();}finally{running=false;}
 };
}
export function createAndroidAttestationVerifier({policy,revocations,runVerifier}){
 if(typeof policy?.acceptAttested!=='function'||typeof revocations?.current!=='function'||typeof runVerifier!=='function')throw Error('IAM_ATTESTATION_ADAPTERS_REQUIRED');
 return async ({attestation,expectedNonce,expectedProduct,expectedSpki})=>{
  const certificates=chain(attestation);
  // Only trusted server supplies nonce and revocations. Client cannot send
  // certificate status or a verification result as part of attestation.
  const revokedSerials=await revocations.current();
  if(!Array.isArray(revokedSerials)||revokedSerials.some(s=>!serial(s)))unavailable();
  let result;
  try{result=await runVerifier({certificates,expectedNonce,revokedSerials});}catch{unavailable();}
  if(result?.status==='DENIED')deny();
  if(result?.status!=='VERIFIED')unavailable();
  return policy.acceptAttested(result,{expectedNonce,expectedProduct,expectedSpki});
 };
}
