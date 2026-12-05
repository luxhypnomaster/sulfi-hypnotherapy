import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createSnapshotStore,createGasStorePort,validateSnapshot} from './storage.mjs';
import {createOrchestrator} from './orchestration.mjs';
const request=(requestId='a',serverId='p22')=>({version:1,requestId,serverId,environment:'staging',operation:'backup.tick'});
const authority=r=>({verified:true,mode:'AUTO',principalRef:'scheduler',policyAdmitted:true,policyRevision:1,expiresAt:2000,requestId:r.requestId,serverId:r.serverId,environment:r.environment,operation:r.operation});
const grant=j=>({verified:true,jobId:j.id,policyRevision:1,expiresAt:2000});
const receipt=j=>({receiptId:'r1',jobId:j.id,fence:j.fence,operation:j.request.operation,serverId:j.request.serverId,environment:j.request.environment,status:'PASS',runRef:'run1',final:true});
const proof=v=>({verified:true,receiptId:v.receiptId,jobId:v.jobId,fence:v.fence,status:v.status,runRef:v.runRef,safeToRelease:true});
const err=(fn,code)=>assert.throws(fn,e=>e.message===code);
function fixture({maxChunks=16,init=true}={}){
  const data=new Map();let locked=false,hook=()=>{},now=1000;
  const port={withLock(fn){if(locked)throw Error('STORE_BUSY');locked=true;try{return fn();}finally{locked=false;}},
    get(k){assert(locked);return data.get(k)??null;},keys(){assert(locked);return [...data.keys()];},
    set(k,v){assert(locked);hook(k,v,'before');data.set(k,v);hook(k,v,'after');},
    sha256:s=>createHash('sha256').update(s).digest('hex')};
  const reopen=()=>createSnapshotStore(port,{clock:()=>now,maxChunks});
  const store=reopen();if(init)store.initialize();
  const orch=(executor={},st=store)=>createOrchestrator({store:st,executor,clock:()=>now});
  const enqueue=(r=request(),s=store)=>orch({},s).enqueue(r,authority(r));
  return {data,port,store,reopen,orch,enqueue,hook:f=>{hook=f;},clock:n=>{now=n;}};
}
test('missing state is not implicit genesis; explicit genesis once',()=>{
  const f=fixture({init:false});err(()=>f.store.read(),'STATE_MISSING');err(()=>f.enqueue(),'STATE_MISSING');f.store.initialize();err(()=>f.store.initialize(),'STATE_ALREADY_OR_PARTIALLY_INITIALIZED');
});
test('partial genesis cannot silently restart',()=>{
  const f=fixture({init:false});f.hook((k,v,p)=>{if(k.endsWith('.head')&&p==='before')throw Error('crash');});err(()=>f.store.initialize(),'STORE_WRITE_UNCERTAIN');err(()=>f.reopen().initialize(),'STATE_ALREADY_OR_PARTIALLY_INITIALIZED');
});
test('queue persists; exact replay does not advance revision',()=>{
  const f=fixture(),j=f.enqueue();const r=f.reopen();assert.deepEqual(r.read().jobs,[j]);assert.deepEqual(f.enqueue(request(),r),j);assert.equal(r.read().revision,1);
});
test('CAS conflict rejects stale writer',()=>{
  const f=fixture(),a=f.store.read(),r=request('b');f.enqueue();err(()=>f.store.apply({type:'ENQUEUE',request:r},{authority:authority(r)},a.revision),'REVISION_CONFLICT');
});
test('staging interrupted before HEAD leaves committed state intact',()=>{
  const f=fixture();f.enqueue();f.hook((k,v,p)=>{if(k.includes('.a.')&&p==='after')throw Error('crash');});err(()=>f.enqueue(request('b')),'STORE_WRITE_UNCERTAIN');assert.equal(f.reopen().read().revision,1);assert.equal(f.reopen().read().jobs.length,1);
});
test('HEAD acknowledged ambiguously: restart observes committed revision; no blind reset',()=>{
  const f=fixture();f.hook((k,v,p)=>{if(k.endsWith('.head')&&p==='after')throw Error('crash');});err(()=>f.enqueue(),'STORE_WRITE_UNCERTAIN');assert.equal(f.reopen().read().jobs.length,1);f.hook(()=>{});f.enqueue(request(),f.reopen());assert.equal(f.reopen().read().revision,1);
});
test('missing current part fails closed, no old slot fallback',()=>{
  const f=fixture();f.enqueue();f.data.delete('gas7.queue.v1.b.0');err(()=>f.reopen().read(),'STATE_PART_MISSING');
});
test('tampered current snapshot fails digest',()=>{
  const f=fixture();f.enqueue();f.data.set('gas7.queue.v1.b.0','{}');err(()=>f.reopen().read(),'STATE_DIGEST_MISMATCH');
});
test('corrupt head and invalid snapshot rejected',()=>{
  const f=fixture();f.data.set('gas7.queue.v1.head','not-json');err(()=>f.reopen().read(),'STATE_CORRUPT');err(()=>validateSnapshot({version:1,revision:0,nextFence:1,jobs:[{}]}),'STATE_JOB_INVALID');
});
test('bounded capacity never commits partial snapshot',()=>{
  const f=fixture({maxChunks:1});let capacity=false;for(let i=0;i<30;i++){const before=f.store.read().revision;try{f.enqueue(request('id'+i));}catch(e){assert.equal(e.message,'STORE_CAPACITY');assert.equal(f.reopen().read().revision,before);capacity=true;break;}}assert(capacity);
});
test('dispatch occurs only after durable claim; uncertain claim commit never dispatches',()=>{
  const f=fixture(),j=f.enqueue();let calls=0;f.hook((k,v,p)=>{if(k.endsWith('.head')&&p==='after')throw Error('crash');});err(()=>f.orch({dispatch(){calls++;}}).claimAndDispatch(j.id,grant(j)),'STORE_WRITE_UNCERTAIN');assert.equal(calls,0);assert.equal(f.reopen().read().jobs[0].status,'PREPARED');
});
test('dispatch observes durable claim; acceptance not PASS',()=>{
  const f=fixture(),j=f.enqueue();const o=f.orch({dispatch(job){assert.equal(f.reopen().read().jobs[0].fence,job.fence);assert.equal(f.reopen().read().jobs[0].status,'CLAIMED');return {kind:'ACCEPTED',runRef:'run1'};}});assert.equal(o.claimAndDispatch(j.id,grant(j)).status,'DISPATCHED');
});
test('lost dispatch response holds fence; reconcile never dispatches',()=>{
  const f=fixture(),j=f.enqueue(),b=f.enqueue(request('b'));let calls=0;
  const o=f.orch({dispatch(){calls++;throw Error('timeout');},observe(){return {kind:'ABSENT'};}});
  assert.equal(o.claimAndDispatch(j.id,grant(j)).status,'UNKNOWN');const r=f.orch({dispatch(){calls++;},observe(){return {kind:'ABSENT'};}},f.reopen());assert.equal(r.reconcile(j.id).status,'UNKNOWN');err(()=>r.claimAndDispatch(b.id,grant(b)),'SERVER_BUSY_OR_UNKNOWN');assert.equal(calls,1);
});
test('external success before local ACK write interruption reconciles verified receipt',()=>{
  const f=fixture(),j=f.enqueue();const o=f.orch({dispatch(){f.hook((k,v,p)=>{if(k.endsWith('.head')&&p==='before')throw Error('crash');});return {kind:'ACCEPTED',runRef:'run1'};}});
  err(()=>o.claimAndDispatch(j.id,grant(j)),'DISPATCH_OUTCOME_UNRECORDED');f.hook(()=>{});const r=f.orch({observe(job){const v=receipt(job);return {kind:'FINAL',receipt:v,proof:proof(v)};}},f.reopen());assert.equal(r.reconcile(j.id).status,'PASS');
});
test('unsafe final receipt cannot release a fence',()=>{
  const f=fixture(),j=f.enqueue();const o=f.orch({dispatch(){throw Error('timeout');},observe(job){const v=receipt(job);return {kind:'FINAL',receipt:v,proof:{...proof(v),safeToRelease:false}};}});o.claimAndDispatch(j.id,grant(j));err(()=>o.reconcile(j.id),'FINAL_RECEIPT_REQUIRED');assert.equal(f.reopen().read().jobs[0].status,'UNKNOWN');
});
test('separate servers can claim independently',()=>{
  const f=fixture(),a=f.enqueue(),b=f.enqueue(request('b','other'));const o=f.orch({dispatch(){return {kind:'ACCEPTED',runRef:'run1'};}});assert.equal(o.claimAndDispatch(a.id,grant(a)).fence,1);assert.equal(o.claimAndDispatch(b.id,grant(b)).fence,2);
});
test('execution grant expires while waiting for lock: fail closed',()=>{
  const f=fixture(),a=f.enqueue();f.clock(2000);err(()=>f.orch({dispatch(){assert.fail('dispatch');}}).claimAndDispatch(a.id,grant(a)),'EXECUTION_RECHECK_REQUIRED');
});
test('checkpoint exports verified snapshot without changing revision',()=>{
  const f=fixture();f.enqueue();const c=f.reopen().exportCheckpoint();assert.equal(c.head.revision,1);assert.equal(c.state.revision,1);assert.equal(c.head.digest,f.port.sha256(JSON.stringify(c.state)));
});
test('GAS port lock released on exception; digest and properties mapping',()=>{
  let held=false;const map=new Map();
  const port=createGasStorePort({LockService:{getScriptLock:()=>({tryLock:()=>{if(held)return false;held=true;return true;},releaseLock:()=>{held=false;}})},PropertiesService:{getScriptProperties:()=>({getProperty:k=>map.get(k)??null,setProperty:(k,v)=>map.set(k,v),getKeys:()=>[...map.keys()]})},Utilities:{DigestAlgorithm:{SHA_256:'sha'},Charset:{UTF_8:'utf8'},computeDigest:(alg,s,enc)=>[...createHash('sha256').update(s).digest()].map(x=>x>127?x-256:x)}});
  err(()=>port.withLock(()=>{throw Error('test');}),'test');assert.equal(held,false);const s=createSnapshotStore(port);s.initialize();assert.equal(s.read().revision,0);assert.equal(port.sha256('abc'),createHash('sha256').update('abc').digest('hex'));
});

test('admission reserves room for final receipts after capacity denial',()=>{
  const f=fixture({maxChunks:1});const jobs=[];
  for(let i=0;i<30;i++){try{jobs.push(f.enqueue(request('id'+i)));}catch(e){assert.equal(e.message,'STORE_CAPACITY');break;}}
  assert(jobs.length>0&&jobs.length<30);
  const runRef='r'.repeat(128);
  const o=f.orch({dispatch(){return {kind:'ACCEPTED',runRef};},observe(j){const v={...receipt(j),receiptId:'r'.repeat(128),runRef};return {kind:'FINAL',receipt:v,proof:proof(v)};}});
  for(const j of jobs){assert.equal(o.claimAndDispatch(j.id,grant(j)).status,'DISPATCHED');assert.equal(o.reconcile(j.id).status,'PASS');}
  assert.equal(f.store.read().jobs.every(j=>j.status==='PASS'),true);
});

test('uncertain BEGIN_SEND commit does not dispatch, keeps possibly-sent fence',()=>{
  const f=fixture(),j=f.enqueue();let heads=0,calls=0;
  f.hook((k,v,p)=>{if(k.endsWith('.head')&&p==='after'&&++heads===2)throw Error('crash');});
  err(()=>f.orch({dispatch(){calls++;}}).claimAndDispatch(j.id,grant(j)),'STORE_WRITE_UNCERTAIN');
  assert.equal(calls,0);assert.equal(f.reopen().read().jobs[0].status,'CLAIMED');
});
