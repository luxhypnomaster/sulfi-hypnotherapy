import {createCoordinatorCore} from './core.mjs';

// Single GAS script writer domain. All readers and writers MUST use the same lock.
// No external IO, credential access, or implicit initialization.
const core=createCoordinatorCore();
const fail=code=>{throw new Error(code);};
const obj=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const nat=x=>Number.isSafeInteger(x)&&x>=0;
const ident=(x,max=96)=>typeof x==='string'&&x.length<=max&&/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(x);
const digestOK=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const keysOK=(x,keys)=>obj(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.prototype.hasOwnProperty.call(x,k));
const active=new Set(['PREPARED','CLAIMED','DISPATCHED','UNKNOWN']);
const statuses=new Set(['QUEUED','PREPARED','CLAIMED','DISPATCHED','UNKNOWN','PASS','FAIL','CANCELLED']);
const receiptKeys=['receiptId','jobId','fence','operation','serverId','environment','status','runRef','final'];
export function validateSnapshot(s){
  if(!keysOK(s,['version','revision','nextFence','jobs'])||s.version!==1||!nat(s.revision)||!nat(s.nextFence)||s.nextFence<1||!Array.isArray(s.jobs))fail('STATE_INVALID');
  const ids=new Set(),fences=new Set(),scopes=new Set();
  for(const j of s.jobs){
    const jobKeys=['id','request','mode','principalRef','policyRevision','status','createdAt','updatedAt','fence','runRef','receipt','nextCheckAt','pollCount','remoteStage'];
    if(j?.request?.nativeIntent)jobKeys.push('providerReceipt');
    if(!keysOK(j,jobKeys))fail('STATE_JOB_INVALID');
    let r;try{r=core.normalizeRequest(j.request);}catch{fail('STATE_REQUEST_INVALID');}
    const key=r.serverId+':'+r.environment+':'+r.requestId,scope=r.serverId+':'+r.environment;
    if(j.id!==key||ids.has(key)||JSON.stringify(r)!==JSON.stringify(j.request)||!statuses.has(j.status)||!['AUTO','MANUAL'].includes(j.mode)||!ident(j.principalRef)||!nat(j.policyRevision)||j.policyRevision<1||!nat(j.createdAt)||!nat(j.updatedAt)||j.updatedAt<j.createdAt)fail('STATE_JOB_INVALID');
    if(!nat(j.pollCount)||!([null,'ACCEPTED','QUEUED','RUNNING','WAITING','COMPLETED_UNVERIFIED'].includes(j.remoteStage))|| (active.has(j.status)?!nat(j.nextCheckAt):j.nextCheckAt!==null))fail('STATE_POLL_INVALID');
    if(j.remoteStage!==null&&j.runRef===null)fail('STATE_STAGE_INVALID');
    if(!active.has(j.status)&&j.remoteStage!==null)fail('STATE_STAGE_INVALID');
    ids.add(key);
    if(j.fence!==null){if(!nat(j.fence)||j.fence<1||j.fence>=s.nextFence||fences.has(j.fence))fail('STATE_FENCE_INVALID');fences.add(j.fence);}
    if(active.has(j.status)){if(j.fence===null||scopes.has(scope))fail('STATE_ACTIVE_INVALID');scopes.add(scope);}
    if(j.runRef!==null&&!ident(j.runRef,128))fail('STATE_RUN_INVALID');
    if(['QUEUED','CANCELLED'].includes(j.status)&&(j.fence!==null||j.runRef!==null))fail('STATE_JOB_INVALID');
    if(['PREPARED','CLAIMED'].includes(j.status)&&j.runRef!==null)fail('STATE_RUN_INVALID');
    if(j.status==='DISPATCHED'&&j.runRef===null)fail('STATE_RUN_INVALID');
    if(r.nativeIntent){
      if(j.mode!=='MANUAL')fail('NATIVE_MODE_INVALID');
      if(j.providerReceipt!==null){
        const p=core.normalizeNativeReceipt(j.providerReceipt,r);
        if(JSON.stringify(p)!==JSON.stringify(j.providerReceipt)||j.runRef!==p.operationId||
          !['DISPATCHED','UNKNOWN','PASS','FAIL'].includes(j.status))fail('NATIVE_RECEIPT_INVALID');
      }else if(['DISPATCHED','PASS','FAIL'].includes(j.status)||j.runRef!==null)fail('NATIVE_RECEIPT_REQUIRED');
    }
    if(['PASS','FAIL'].includes(j.status)){
      const v=j.receipt;
      if(j.fence===null||j.runRef===null||!keysOK(v,receiptKeys)||!ident(v.receiptId,128)||v.jobId!==j.id||v.fence!==j.fence||v.operation!==r.operation||v.serverId!==r.serverId||v.environment!==r.environment||v.status!==j.status||v.runRef!==j.runRef||v.final!==true)fail('STATE_RECEIPT_INVALID');
    }else if(j.receipt!==null)fail('STATE_RECEIPT_INVALID');
  }
  return s;
}
function chunks(s){
  const out=[];
  for(let i=0;i<s.length;){
    let end=Math.min(i+2000,s.length);
    // Do not split a surrogate pair between Properties values.
    if(end<s.length&&s.charCodeAt(end-1)>=0xd800&&s.charCodeAt(end-1)<=0xdbff)end--;
    out.push(s.slice(i,end));i=end;
  }
  return out;
}
function parse(s){try{return JSON.parse(s);}catch{fail('STATE_CORRUPT');}}

// port: synchronous withLock(fn), get(key)->string|null, set(key,string), keys(), sha256(text).
// HEAD is the sole commit point. Inactive slot is staged and verified first.
// An unacknowledged write NEVER yields an execution permit. No fallback to old slot.
// This is a candidate for real GAS; the controlled model assumes single-property writes
// and lock semantics. It is not a cross-script distributed CAS or independent recovery copy.
export function createSnapshotStore(port,{clock=()=>Date.now(),prefix='gas7.queue.v1.',maxChunks=16}={}){
  if(!ident(prefix,64)||!nat(maxChunks)||maxChunks<1||maxChunks>32)fail('STORE_CONFIG_INVALID');
  const headKey=prefix+'head',partKey=(slot,i)=>prefix+slot+'.'+i;
  const sha=x=>{const h=port.sha256(x);if(!digestOK(h))fail('DIGEST_INVALID');return h;};
  function readSlot(h){
    if(!keysOK(h,['format','slot','revision','parts','digest'])||h.format!==1||!nat(h.revision)||h.slot!==(h.revision%2?'b':'a')||!nat(h.parts)||h.parts<1||h.parts>maxChunks||!digestOK(h.digest))fail('STATE_HEAD_INVALID');
    let raw='';
    for(let i=0;i<h.parts;i++){const p=port.get(partKey(h.slot,i));if(typeof p!=='string'||p.length<1||p.length>2000)fail('STATE_PART_MISSING');raw+=p;}
    if(sha(raw)!==h.digest)fail('STATE_DIGEST_MISMATCH');
    const s=validateSnapshot(parse(raw));if(s.revision!==h.revision)fail('STATE_REVISION_MISMATCH');
    return s;
  }
  function load(){
    const raw=port.get(headKey);if(raw===null)fail('STATE_MISSING');
    const head=parse(raw);return {head,state:readSlot(head)};
  }
  // Reserve worst-case final-receipt space when admitting new jobs. A full
  // queue must not deadlock an already admitted operation solely on receipt growth.
  function reserveTerminalSpace(s){
    const max=Number.MAX_SAFE_INTEGER,runRef='r'.repeat(128),receiptId='r'.repeat(128);
    const projected={...s,revision:max,nextFence:max,jobs:s.jobs.map(j=>{
      if(!['QUEUED','PREPARED','CLAIMED','DISPATCHED','UNKNOWN'].includes(j.status))return j;
      const r=j.request;
      const provider=r.nativeIntent?{providerReceipt:{kind:'ACCEPTED',operationId:'f'.repeat(36),generation:'9'.repeat(20),
        deploymentId:'f'.repeat(36),releaseId:r.nativeIntent.releaseId,commitSha:r.nativeIntent.commitSha}}:{};
      return {...j,...provider,updatedAt:max,fence:max,runRef,status:'PASS',pollCount:max,nextCheckAt:max,remoteStage:'COMPLETED_UNVERIFIED',
        receipt:{receiptId,jobId:j.id,fence:max,operation:r.operation,serverId:r.serverId,environment:r.environment,status:'PASS',runRef,final:true}};
    })};
    if(chunks(JSON.stringify(projected)).length>maxChunks)fail('STORE_CAPACITY');
  }
  function save(s){
    validateSnapshot(s);
    const raw=JSON.stringify(s),parts=chunks(raw);
    if(parts.length>maxChunks)fail('STORE_CAPACITY');
    const h={format:1,slot:s.revision%2?'b':'a',revision:s.revision,parts:parts.length,digest:sha(raw)};
    try{
      parts.forEach((v,i)=>port.set(partKey(h.slot,i),v));
      if(JSON.stringify(readSlot(h))!==raw)fail('STATE_STAGE_READBACK');
      port.set(headKey,JSON.stringify(h));
      const observed=load();
      if(JSON.stringify(observed.head)!==JSON.stringify(h)||JSON.stringify(observed.state)!==raw)fail('STATE_COMMIT_READBACK');
    }catch{fail('STORE_WRITE_UNCERTAIN');}
    return s;
  }
  return {
    // Explicit, trusted provisioning only. Refuse orphan chunks after interrupted genesis.
    initialize:()=>port.withLock(()=>{
      if(port.keys().some(k=>k.startsWith(prefix)))fail('STATE_ALREADY_OR_PARTIALLY_INITIALIZED');
      return save(core.emptyState());
    }),
    read:()=>port.withLock(()=>load().state),
    // Export only; a separately authorized independent checkpoint sink is not wired yet.
    exportCheckpoint:()=>port.withLock(()=>load()),
    apply:(event,context,expectedRevision)=>port.withLock(()=>{
      const {state}=load();
      const t=core.transition(state,event,{...context,now:clock(),expectedRevision});
      if(t.changed){if(event.type==='ENQUEUE')reserveTerminalSpace(t.state);save(t.state);}
      return t.result;
    })
  };
}

// Only for the existing GAS project after separate deployment approval. Inject services
// to keep the module executable in Node; no getScriptProperties at import time.
export function createGasStorePort({LockService,PropertiesService,Utilities}){
  const props=PropertiesService.getScriptProperties();
  return {
    withLock(fn){const lock=LockService.getScriptLock();if(!lock.tryLock(5000))fail('STORE_BUSY');try{return fn();}finally{lock.releaseLock();}},
    get:k=>props.getProperty(k),
    set:(k,v)=>props.setProperty(k,v),
    keys:()=>props.getKeys(),
    sha256:s=>Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,s,Utilities.Charset.UTF_8).map(b=>('0'+((b+256)%256).toString(16)).slice(-2)).join('')
  };
}
