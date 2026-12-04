// S2-D controlled candidate. No default transport, no stored real key,
// no workflow dispatch, no live credentials. Transport/signers are trusted ports.
const fail=code=>{throw Object.assign(Error(code),{code});};
const check=(v,c)=>{if(!v)fail(c);};
const num=v=>typeof v==='string'&&/^[1-9][0-9]{0,15}$/.test(v)&&Number.isSafeInteger(Number(v));
const id=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
const b64=v=>typeof v==='string'&&/^[A-Za-z0-9_-]+$/.test(v);
const nowSec=()=>Math.floor(Date.now()/1000);
export function createAppTokenIssuer({clientId,installationId,repositoryId,mode,signRs256,encodeUtf8,transport,checkCurrentGrant,clock=nowSec}){
 check(id(clientId)&&num(installationId)&&num(repositoryId)&&['DIAGNOSTIC_READ','SYNTHETIC_DISPATCH'].includes(mode)&&
  [signRs256,encodeUtf8,transport,checkCurrentGrant,clock].every(f=>typeof f==='function'),'S2_APP_CONFIG');
 const level=mode==='DIAGNOSTIC_READ'?'read':'write';
 const target='https://api.github.com/app/installations/'+installationId+'/access_tokens';
 let cache=null,pending=null;
 const grant=async()=>{
  let g;try{g=await checkCurrentGrant({mode,clientId,installationId,repositoryId});}catch{fail('S2_APP_GRANT');}
  const now=clock();
  check(g?.status==='CURRENT'&&g.mode===mode&&g.clientId===clientId&&g.installationId===installationId&&g.repositoryId===repositoryId&&id(g.revisionRef)&&Number.isSafeInteger(g.expiresAt)&&g.expiresAt>now,'S2_APP_GRANT');
  return {revisionRef:g.revisionRef,expiresAt:g.expiresAt};
 };
 async function mint(g){
  const now=clock();check(Number.isSafeInteger(now)&&now>60,'S2_APP_CLOCK');
  const h=encodeUtf8(JSON.stringify({alg:'RS256',typ:'JWT'}));
  const p=encodeUtf8(JSON.stringify({iat:now-60,exp:now+240,iss:clientId}));
  check(b64(h)&&b64(p),'S2_APP_SIGN');
  const msg=h+'.'+p;
  let sig;try{sig=await signRs256(msg);}catch{fail('S2_APP_SIGN');}
  check(b64(sig)&&sig.length>=342&&sig.length<=684,'S2_APP_SIGN');
  let r;try{r=await transport({url:target,method:'POST',redirect:'error',timeoutMs:10000,maxBytes:65536,headers:{Authorization:'Bearer '+msg+'.'+sig,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28','Content-Type':'application/json'},body:JSON.stringify({repository_ids:[Number(repositoryId)],permissions:{actions:level}})});}catch{fail('S2_APP_UNAVAILABLE');}
  // Trusted transport must enforce bounded response, TLS, no redirect and
  // no request/header logging. Do not retry unknown POST outcomes.
  check(r?.status===201&&typeof r.body==='string'&&r.body.length<=65536,'S2_APP_UNAVAILABLE');
  let x;try{x=JSON.parse(r.body);}catch{fail('S2_APP_RESPONSE');}
  const expiry=Date.parse(x?.expires_at)/1000;
  check(typeof x?.token==='string'&&/^[A-Za-z0-9_.-]{16,8192}$/.test(x.token)&&Number.isSafeInteger(expiry)&&expiry>clock()+60&&expiry<=now+3660,'S2_APP_RESPONSE');
  check(x.permissions?.actions===level&&Object.entries(x.permissions).every(([k,v])=>k==='actions'&&v===level||k==='metadata'&&v==='read')&&
   Array.isArray(x.repositories)&&x.repositories.length===1&&Number.isSafeInteger(x.repositories[0]?.id)&&String(x.repositories[0].id)===repositoryId,'S2_APP_SCOPE');
  const current=await grant();
  check(current.revisionRef===g.revisionRef,'S2_APP_GRANT');
  return {token:x.token,expiresAt:Math.min(expiry,current.expiresAt),revisionRef:g.revisionRef};
 }
 return Object.freeze({async getToken(){
  const g=await grant(),now=clock();
  if(cache&&cache.revisionRef===g.revisionRef&&Math.min(cache.expiresAt,g.expiresAt)>now+60)return Object.freeze({...cache,expiresAt:Math.min(cache.expiresAt,g.expiresAt)});
  cache=null;
  if(!pending)pending=mint(g).finally(()=>{pending=null;});
  const result=await pending,current=await grant();
  check(result.revisionRef===current.revisionRef&&Math.min(result.expiresAt,current.expiresAt)>clock()+60,'S2_APP_GRANT');
  cache={...result,expiresAt:Math.min(result.expiresAt,current.expiresAt)};
  return Object.freeze({...cache});
 }});
}
// GAS-compatible JWT signer adapter. No PropertiesService, UrlFetchApp or key
// retrieval here. Actual GAS transport and custody remain independent gates.
export function createGasAppSigner(utilities,privateKey){
 check(typeof utilities?.base64EncodeWebSafe==='function'&&typeof utilities?.computeRsaSha256Signature==='function'&&typeof privateKey==='string','S2_APP_SIGN');
 const enc=v=>utilities.base64EncodeWebSafe(v).replace(/=+$/,'');
 return {encodeUtf8:s=>utilities.base64EncodeWebSafe(s,utilities.Charset.UTF_8).replace(/=+$/,''),signRs256:s=>enc(utilities.computeRsaSha256Signature(s,privateKey,utilities.Charset.UTF_8))};
}
