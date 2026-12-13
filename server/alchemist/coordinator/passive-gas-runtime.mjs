// Source contract: ONREZA/nrz-cli 8b998cba38c3690d53511026e1a90f2148946e00 api/openapi.json and src/api/client.rs.
// ONREZA documented Deploy preset: all read grants plus deployment/env write.
// These are actual credential grants, not GAS7 operation authorization.
// A reader may carry this bounded superset; the transport stays GET-only.
export function providerReadPermissions(permissions,requireProjects=false){
 const narrow=['deployments.read','projects.read'];
 const allowed=[...narrow,'env.read','domains.read','team.read','billing.read','deployments.write','env.write'];
 return Array.isArray(permissions)&&new Set(permissions).size===permissions.length&&
  permissions.includes('deployments.read')&&permissions.every(x=>allowed.includes(x))&&
  (!(requireProjects||permissions.some(x=>!narrow.includes(x)))||permissions.includes('projects.read'));
}
export function createOnrezaServingReader({UrlFetchApp,clock,environmentId,targetRef,readCredential,admit,allowDeployPermissions=false}){
  const uuid=x=>typeof x==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x);
  if(!uuid(environmentId)||!/^[A-Za-z0-9_-]{1,128}$/.test(targetRef||"")||typeof clock!=="function"||typeof readCredential!=="function"||typeof admit!=="function"||typeof UrlFetchApp?.fetch!=="function")throw Error("SERVING_CONFIG");
  const url="https://api.onreza.ru/v1/environments/"+environmentId+"/serving";
  return function readEvidence({targetRef:requested,deadlineMs,noWake}){
    if(requested!==targetRef||noWake!==true||!Number.isSafeInteger(deadlineMs)||clock()>=deadlineMs)return null;
    // Trusted private custody must independently verify actual key permissions,
    // target mapping and no-wake capability before returning an admitted credential.
    const c=readCredential();
    if(!c||typeof c.token!=="string"||!/^nrz_[A-Za-z0-9]{32}$/.test(c.token)||!(allowDeployPermissions===true?providerReadPermissions(c.permissions):
      Array.isArray(c.permissions)&&c.permissions.includes("deployments.read")&&c.permissions.every(p=>["deployments.read","projects.read"].includes(p)))||admit({environmentId,targetRef,credential:c,noWake:true,now:clock()})!==true)return null;
    const r=UrlFetchApp.fetch(url,{method:"get",headers:{"X-API-Key":c.token,"Accept":"application/json","Cache-Control":"no-cache"},followRedirects:false,validateHttpsCertificates:true,muteHttpExceptions:true});
    const now=clock();if(now>deadlineMs||r.getResponseCode()!==200)return null;
    const raw=r.getContentText();if(typeof raw!=="string"||raw.length>65536)return null;
    const v=JSON.parse(raw),d=v?.desired,o=v?.observed;
    if(v?.environmentId!==environmentId||!d||!o||typeof d.activeEverywhere!=="boolean"||typeof o.known!=="boolean"||typeof d.generation!=="string"||!/^(0|[1-9][0-9]{0,19})$/.test(d.generation)||typeof d.phase!=="string"||!(d.releaseId===null||uuid(d.releaseId))||!(o.releaseId===null||uuid(o.releaseId)))return null;
    // Serving state is not live process, SQL readiness, sleep or provider recovery.
    const serving=d.activeEverywhere===true&&o.known===true&&uuid(d.releaseId)&&d.releaseId===o.releaseId?"ACTIVE_REVISION_CONFIRMED":"ACTIVATION_UNCONFIRMED";
    return {targetRef,verified:true,source:"PROVIDER",state:"UNKNOWN",observedAt:now,validUntil:now+300000,serving};
  };
}
export function createPassiveRecordStore(port){
  // Must only be called inside the existing GAS script lock. No queue or IAM state.
  const key="gas7.passive.v1.record";
  function load(){
    const raw=port.get(key);if(raw===null)return null;
    if(typeof raw!=="string"||raw.length>3000)throw Error("OBSERVER_RECORD_INVALID");
    const envelope=JSON.parse(raw);
    if(typeof envelope.body!=="string"||envelope.digest!==port.sha256(envelope.body))throw Error("OBSERVER_RECORD_INVALID");
    const r=JSON.parse(envelope.body);
    if(r?.version!==1||!Number.isSafeInteger(r.revision)||r.revision<1)throw Error("OBSERVER_RECORD_INVALID");
    return r;
  }
  function commit(expected,next){
    const old=load();if((old?.revision??0)!==expected||next?.revision!==expected+1)return false;
    const body=JSON.stringify(next),raw=JSON.stringify({body,digest:port.sha256(body)});
    if(raw.length>3000)throw Error("OBSERVER_RECORD_CAPACITY");
    port.set(key,raw);
    if(port.get(key)!==raw)throw Error("OBSERVER_COMMIT_UNKNOWN");
    return true;
  }
  return {read:load,commit};
}
export function createPassiveGasRuntime({targetRef,environmentId,clock=()=>Date.now(),UrlFetchApp,storePort,readCredential,admitProvider,verifyCurrentMaster,observerFactory,diagnosticClassifier,allowDeployPermissions=false}){
  if(typeof verifyCurrentMaster!=="function"||typeof storePort?.withLock!=="function"||typeof observerFactory!=="function"||typeof diagnosticClassifier!=="function")throw Error("PASSIVE_BINDING_REQUIRED");
  const readEvidence=createOnrezaServingReader({UrlFetchApp,clock,environmentId,targetRef,readCredential,admit:admitProvider,allowDeployPermissions});
  const recordStore=createPassiveRecordStore(storePort);
  const options={targetRef,clock,readEvidence,classify:diagnosticClassifier,authorizeRead:(credential,ctx)=>verifyCurrentMaster(credential,ctx)===true};
  const observer=observerFactory({...options,store:recordStore});
  // Current IAM may itself acquire a script lock. Keep authentication outside
  // the cache lock while the two authority checks surround the serialized read.
  const reader=observerFactory({...options,store:{read:()=>storePort.withLock(recordStore.read),commit:()=>{throw Error("OBSERVER_READ_ONLY");}}});
  // Scheduler is internal only; no public operation may call tick.
  function scheduledTick(){return storePort.withLock(()=>observer.tick());}
  function status(request){
    if(!request||request.version!==1||request.operation!=="gas7.status"||Object.keys(request).some(k=>!["version","operation","credential","parameters","traceId"].includes(k))||("traceId" in request&&(typeof request.traceId!=="string"||! /^[a-f0-9]{32}$/.test(request.traceId)))||typeof request.credential!=="string"||request.credential.length<1||request.credential.length>32768||!request.parameters||Array.isArray(request.parameters)||request.parameters.targetRef!==targetRef||Object.keys(request.parameters).length!==1)return {ok:false,status:403,error:{code:"OBSERVER_ACCESS_DENIED"}};
    try{return {ok:true,status:200,result:reader.read(request.credential)};}
    catch(e){return e?.message==="OBSERVER_ACCESS_DENIED"?{ok:false,status:403,error:{code:"OBSERVER_ACCESS_DENIED"}}:{ok:false,status:503,error:{code:"OBSERVER_UNAVAILABLE"}};}
  }
  return {scheduledTick,status};
}
