import {AsyncLocalStorage} from 'node:async_hooks';
import {createHash} from 'node:crypto';

// IAM-MVP-FINAL-01: read exactly the fixed GAS7-owned Docs object.
// No writer, owner OAuth, auto-genesis, cached grant or legacy fallback.
// Deployment must bind a real read-only credential, exact IAM codec, and
// the GAS7 interlock covering the operation including SQL commit.
// The interlock supplies the authenticated protected current floor; a GET
// or a previously valid digest is not a substitute for that interlock.
const err=code=>{const e=new Error(code);e.code=code;e.status=503;throw e;};
const id=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,180}$/.test(v);
const sha=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const exact=(v,k)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.hasOwn(v,x));
const hash=s=>createHash('sha256').update(s,'utf8').digest('hex');
const keys=['version','state','scope','epoch','sequence','previous','operationId','authority'];
const headKeys=['scope','epoch','sequence','digest','operationId'];
async function boundedJSON(response){
 if(response.status!==200||!response.body)err('IAM_REGISTRY_READ_UNAVAILABLE');
 const reader=response.body.getReader(),parts=[];let total=0;
 try{
  for(;;){
   const {done,value}=await reader.read();if(done)break;
   total+=value.byteLength;
   if(total>1048576){await reader.cancel();err('IAM_REGISTRY_RESPONSE_LIMIT');}
   parts.push(Buffer.from(value));
  }
 }finally{reader.releaseLock();}
 try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts)));}catch{err('IAM_REGISTRY_RESPONSE_INVALID');}
}
export function createGas7AuthorityReader({documentId,scope,epoch,readAccessToken,normalizeAuthority,
 verifyGrant,resolveEnrollmentUid,resolveEnrollmentGrant,resolveEnrollmentDevice,offerEnrollment,withFence,direct=false}){
 if(![documentId,scope,epoch].every(id)||
  typeof direct!=='boolean'||[readAccessToken,normalizeAuthority,...(direct?[]:[verifyGrant,resolveEnrollmentUid,resolveEnrollmentGrant,resolveEnrollmentDevice,offerEnrollment,withFence])].some(f=>typeof f!=='function'))err('IAM_REGISTRY_CONFIG');
 const context=new AsyncLocalStorage();
 const endpoint='https://docs.googleapis.com/v1/documents/'+encodeURIComponent(documentId);
 async function read(floor=null){
  if((floor===null&&!direct)||(floor!==null&&(!exact(floor,headKeys)||floor.scope!==scope||floor.epoch!==epoch||
   !Number.isSafeInteger(floor.sequence)||floor.sequence<1||!sha(floor.digest)||!id(floor.operationId))))err('IAM_REGISTRY_FLOOR_REQUIRED');
  const token=await readAccessToken();
  if(typeof token!=='string'||!token||token.length>8192||/\s/.test(token))err('IAM_REGISTRY_CREDENTIAL_REQUIRED');
  let response;try{
   response=await fetch(endpoint,{method:'GET',headers:{Authorization:'Bearer '+token,Accept:'application/json','Cache-Control':'no-cache'},
    redirect:'error',cache:'no-store',signal:AbortSignal.timeout(15000)});
  }catch{err('IAM_REGISTRY_TRANSPORT_UNAVAILABLE');}
  const doc=await boundedJSON(response);
  // A read-only Docs identity may not receive revisionId. CAS is GAS7-only.
  if(doc?.documentId!==documentId||!Array.isArray(doc.body?.content)||doc.tabs?.length)err('IAM_REGISTRY_DOCUMENT_MISMATCH');
  const body=doc.body.content.filter((e,i)=>!(i===0&&e.sectionBreak));
  const parts=body[0]?.paragraph?.elements;
  if(body.length!==1||!Array.isArray(parts)||!parts.length||parts.some(e=>typeof e.textRun?.content!=='string'))err('IAM_REGISTRY_LAYOUT');
  const raw=parts.map(e=>e.textRun.content).join('');
  if(!raw.endsWith('\n')||raw.slice(0,-1).includes('\n')||raw.length>131073||
   body[0].startIndex!==1||body[0].endIndex!==1+raw.length)err('IAM_REGISTRY_LAYOUT');
  const canonical=raw.slice(0,-1);
  let v;try{v=JSON.parse(canonical);}catch{err('IAM_REGISTRY_JSON');}
  if(!exact(v,keys)||v.version!==1||v.state!=='ACTIVE'||v.scope!==scope||v.epoch!==epoch||
   !Number.isSafeInteger(v.sequence)||v.sequence<1||!id(v.operationId)||!sha(v.previous)||
   (v.sequence===1&&v.previous!=='0'.repeat(64))||(floor!==null&&(v.sequence!==floor.sequence||v.operationId!==floor.operationId)))err('IAM_REGISTRY_NOT_CURRENT');
  const authority=normalizeAuthority(v.authority);
  if(!authority||typeof authority!=='object'||Array.isArray(authority))err('IAM_REGISTRY_PAYLOAD');
  const record={version:1,state:'ACTIVE',scope,epoch,sequence:v.sequence,previous:v.previous,operationId:v.operationId,authority};
  const digest=hash(canonical);
  if(JSON.stringify(record)!==canonical||(floor!==null&&digest!==floor.digest))err('IAM_REGISTRY_HEAD_MISMATCH');
  return {record,head:Object.freeze({scope,epoch,sequence:v.sequence,digest,operationId:v.operationId})};
 }
 if(direct)return Object.freeze({readCurrent:()=>read(),readFloor:read});
 function current(){const state=context.getStore();if(!state?.active)err('IAM_REGISTRY_FENCE_REQUIRED');return state;}
 async function withCurrent(purpose,perform){
  if(context.getStore()||typeof perform!=='function')err('IAM_REGISTRY_FENCE_REQUIRED');
  let called=false,completed=false,closed=false,result;
  try{
   await withFence(purpose,async floor=>{
    if(called||closed)err('IAM_REGISTRY_FENCE_REUSE');
    called=true;
    let verified;
    try{verified=await read(floor);}catch(e){if(e&&typeof e==='object')e.gas7NoEffect=true;throw e;}
    const state={...verified,active:true};
    if(closed)err('IAM_REGISTRY_FENCE_INCOMPLETE');
    try{
     result=await context.run(state,perform);completed=true;
     return result;
    }finally{state.active=false;}
   });
   if(!called||!completed)err('IAM_REGISTRY_FENCE_INCOMPLETE');
   return result;
  }finally{closed=true;}
 }
 return Object.freeze({withCurrent,readFloor:read,
  currentHead:()=>current().head,
  assertGrant:async binding=>await verifyGrant(current().record.authority,binding)===true,
  enrollmentDevice:async binding=>resolveEnrollmentDevice(current().record.authority,binding),
  offerEnrollment:async (binding,c)=>{current();return offerEnrollment(binding,c);},
  admitEnrollment:async binding=>{
   const payload=current().record.authority;
   const grant=resolveEnrollmentGrant(payload,binding);
   return grant&&resolveEnrollmentUid(payload,binding)===grant.uid?grant:null;
  }
 });
}
