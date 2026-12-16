// Native env exec protocol, without CLI installation or secret export.
const key='P22_STAGE26_DATABASE_URL';
const unavailable='DIRECT_DB_SCOPED_VALUE_UNAVAILABLE';
const conflict='DIRECT_DB_SCOPED_CONTEXT_CONFLICT';
const diagnostic=/^DIRECT_DB_SCOPED_(?:RESOLVE|MATERIALIZE)_(?:HTTP_[1-5][0-9]{2}|TRANSPORT|RESPONSE_INVALID|RESPONSE_LIMIT|SECRET_MISSING)$/;
const check=(v,c)=>{if(!v)throw Error(c);};
const present=v=>typeof v==='string'&&v.length>0;
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v);
const fields=['workspaceId','productId','productEnvironmentId','workspaceEnvironmentId','workspaceBindingGeneration','serviceId','sourceId'];
function endpoint(uri,code){
 try{
  if(!present(uri)||/[\s\u0000-\u001f\u007f]/.test(uri)||uri.includes('#'))throw Error();
  const u=new URL(uri),port=u.port?Number(u.port):5432;
  if(!['postgres:','postgresql:'].includes(u.protocol)||!u.hostname||!u.username||!u.password||
   !u.pathname.startsWith('/')||u.pathname.length<2||!Number.isInteger(port)||port<1||port>65535)throw Error();
  const pairs=[...u.searchParams];
  if(new Set(pairs.map(([k])=>k)).size!==pairs.length||pairs.some(([k,v])=>k==='sslmode'?
   !['require','verify-ca','verify-full'].includes(v):k==='connection_limit'?
   !/^[1-9][0-9]{0,9}$/.test(v)||Number(v)>2147483647:true))throw Error();
  const values=[u.hostname.toLowerCase(),port,decodeURIComponent(u.pathname.slice(1)),decodeURIComponent(u.username),decodeURIComponent(u.password)];
  if(values.some(v=>typeof v==='string'&&(!v||/[\u0000-\u001f\u007f]/.test(v))))throw Error();
  return JSON.stringify([...values,pairs.sort(([a],[b])=>a.localeCompare(b))]);
 }catch{throw Error(code);}
}
// The existing scoped GET is authoritative for a visible value. A masked
// value requires the same permission-gated desired snapshot as nrz env exec.
export async function proveScopedDatabase(cfg,material,{materialize,historical,digest,now}){
 check(material.database===cfg.database,'DIRECT_DB_IDENTITY_CONFLICT');
 const expected=endpoint(material.connectionUri,'DIRECT_DB_PROVIDER_URI_INVALID');
 let actual=cfg.databaseValue;
 if(actual==null||actual===''){
  if(typeof materialize!=='function')actual=verifyHistoricalScopedDatabase(cfg,material,{historical,digest,now});
  else try{actual=await materialize(cfg.databaseScope);}catch(e){throw Error(e?.message===conflict||diagnostic.test(e?.message??'')?e.message:unavailable);}
 }
 check(present(actual),unavailable);
 check(endpoint(actual,'DIRECT_DB_SCOPED_VALUE_INVALID')===expected,'DIRECT_DB_SCOPED_VALUE_MISMATCH');
 return {...material,connectionUri:actual};
}
export function createScopedMaterializer({target,credential,fetcher}){
 const base='https://api.onreza.ru/v1/projects/'+target.projectId+'/execution-context/';
 async function post(action,body){
  const prefix='DIRECT_DB_SCOPED_'+action.toUpperCase()+'_';
  let response;
  try{
   response=await fetcher(base+action,{method:'POST',headers:{'X-API-Key':credential,Accept:'application/json','Content-Type':'application/json','Cache-Control':'no-cache'},body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(20000)});
  }catch{throw Error(prefix+'TRANSPORT');}
  const status=response?.status;
  check(Number.isInteger(status)&&status>=100&&status<=599,prefix+'RESPONSE_INVALID');
  check(status===200,prefix+'HTTP_'+status);
  let raw;
  try{raw=await response.text();}catch{throw Error(prefix+'TRANSPORT');}
  check(typeof raw==='string',prefix+'RESPONSE_INVALID');
  check(raw.length<=2097152,prefix+'RESPONSE_LIMIT');
  try{return JSON.parse(raw);}catch{throw Error(prefix+'RESPONSE_INVALID');}
 }
 return async scope=>{
  check(scope&&[scope.workspaceId,scope.workspaceEnvironmentId,scope.sourceId].every(uuid)&&typeof scope.workspaceBindingGeneration==='string'&&/^(0|[1-9][0-9]{0,19})$/.test(scope.workspaceBindingGeneration),conflict);
  const expected={...scope,productId:target.projectId,productEnvironmentId:target.environmentId,serviceId:target.serviceId};
  const bound=v=>v?.protocolVersion==='execution-context-v3'&&fields.every(k=>v.context?.[k]===expected[k])&&
   v.context.selectionSource==='EXPLICIT'&&[null,target.branch,'refs/heads/'+target.branch].includes(v.context.sourceRef);
  const resolved=await post('resolve',{environment:target.environmentId,serviceId:target.serviceId,sourceRef:null,selectionSource:'EXPLICIT'});
  check(bound(resolved),conflict);
  const v=await post('materialize',{environmentId:target.environmentId,serviceId:target.serviceId,sourceRef:resolved.context.sourceRef,purpose:'EXEC',selectionSource:'EXPLICIT'});
  check(bound(v)&&v.context.sourceRef===resolved.context.sourceRef&&v.snapshot?.source==='DESIRED_STATE'&&v.snapshot.deploymentId===null&&
   /^v1:[a-f0-9]{64}$/i.test(v.snapshot.fingerprint??'')&&present(v.snapshot.resolvedAt)&&Number.isFinite(Date.parse(v.snapshot.resolvedAt)),conflict);
  check(Array.isArray(v.secretKeys)&&v.secretKeys.includes(key)&&v.variables&&Object.hasOwn(v.variables,key)&&present(v.variables[key]),'DIRECT_DB_SCOPED_MATERIALIZE_SECRET_MISSING');
  return v.variables[key];
 };
}

// Historical protected value-readback is evidence, not an approval to deploy.
// The custodian's original record is trusted through existing protected GitHub
// secret custody. No GAS7 RPC, plan, claim, runtime or time-limited permission.
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
export function canonicalConfigSnapshot(v){
 return {context:v.context,rows:v.effective.map(z=>({id:z.id,key:z.key,isSecret:z.isSecret,environmentId:z.environmentId,inherited:z.inherited,updatedAt:z.updatedAt,note:z.note,value:z.isSecret?null:z.value})).sort((a,b)=>a.key.localeCompare(b.key))};
}
export function verifyHistoricalScopedDatabase(cfg,material,{historical,digest,now=Date.now()}){
 let record;
 try{record=typeof historical==='string'?JSON.parse(historical):historical;}catch{throw Error('DIRECT_DB_HISTORICAL_PROOF_UNAVAILABLE');}
 const e=record?.configurationQualification,b=record?.databaseBinding,c=cfg.databaseSnapshot?.context,env=c?.environment;
 const fail='DIRECT_DB_HISTORICAL_PROOF_INVALID',stale='DIRECT_DB_HISTORICAL_PROOF_STALE';
 check(e&&b&&c&&env&&typeof digest==='function','DIRECT_DB_HISTORICAL_PROOF_UNAVAILABLE');
 check(e.kind==='PROVIDER_QUALIFIED_CONFIG_STAGING_V2'&&hex(e.evidenceDigest)&&hex(e.snapshotDigest)&&hex(e.verifiedDatabaseUriDigest)&&
  typeof e.evidenceRef==='string'&&/^[A-Za-z0-9_-]{1,180}$/.test(e.evidenceRef)&&
  e.evidenceDigest===digest(Object.fromEntries(Object.entries(e).filter(([k])=>k!=='evidenceDigest')))&&
  JSON.stringify(e.semantics)===JSON.stringify(['EXCLUSIVE_CONFIG_WRITER','SCOPED_STAGED_CONFIG','NO_INDEPENDENT_AUTO','PROTECTED_VALUE_READBACK'])&&
  Number.isSafeInteger(e.observedAt)&&e.observedAt>0&&e.observedAt<=now&&Number.isSafeInteger(e.validUntil)&&e.validUntil>e.observedAt,fail);
 check(e.provider?.projectId===c.productId&&e.provider?.serviceId===c.serviceId&&e.provider?.environmentId===env.productEnvironmentId&&
  e.provider?.sourceId===c.sourceId&&uuid(c.productId)&&uuid(c.serviceId)&&uuid(c.sourceId)&&uuid(env.productEnvironmentId),stale);
 const db=material.databaseBinding;
 check(db&&['databaseId','attachmentId','providerBranchId','connectionMode'].every(k=>typeof b[k]==='string'&&b[k].length>0&&b[k]===db[k])&&b.connectionMode==='direct',stale);
 check(b.uriDigest===e.verifiedDatabaseUriDigest&&digest(material.connectionUri)===e.verifiedDatabaseUriDigest,stale);
 // The whole current scoped snapshot (including update timestamps) must
 // be identical to the actual protected readback. Never trust a masked
 // row by itself. Expiry of the former deployment permission is irrelevant:
 // this is a factual prior measurement, not permission to run.
 check(Array.isArray(cfg.databaseSnapshot.rows)&&cfg.databaseSnapshot.rows.some(z=>z.key===key&&z.isSecret===true&&typeof z.updatedAt==='string'&&z.updatedAt.length>0)&&
  digest(cfg.databaseSnapshot)===e.snapshotDigest,stale);
 return material.connectionUri;
}
