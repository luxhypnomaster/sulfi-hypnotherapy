import test from 'node:test';
import assert from 'node:assert/strict';
import {digest} from '../core/contracts.mjs';
import {createNormalPlane} from '../research/iam/normal_plane.mjs';
import {createPendingEnrollment} from '../research/iam/pending_enrollment.mjs';
import {trackGas7Transaction,trackNormalEffect} from '../research/iam/gas7_effect_client.mjs';
const cp=v=>JSON.parse(JSON.stringify(v));
const head=(sequence=1)=>({scope:'scope',epoch:'epoch',sequence,digest:String(sequence).repeat(64),operationId:'genesis-'+sequence});
function fixture(){
 let rows=new Map(),security={revision:'0',recovery_status:'QUARANTINED'},tail=Promise.resolve(),n=0;
 let floor=head(),remote=null,receipt=null,offline=false,lostOpen=false,lostClose=false,gateFault=null;
 const calls={open:0,close:0,status:0};
 const repository={transaction(fn,options={}){
  const run=tail.then(async()=>{
   if(gateFault&&!options.readOnly){const f=gateFault;gateFault=null;options.onSettlement?.(f.outcome);const e=Error('FIXTURE_SQL_CONFLICT');e.code=f.code;throw e;}
   const before=cp([...rows]),old=cp(security);
   const c={async query(sql,args=[]){
    if(sql==='SELECT current_database() AS database')return {rows:[{database:'db'}]};
    if(sql.startsWith('SELECT revision,recovery_status FROM'))return {rows:[cp(security)]};
    if(sql.startsWith('SELECT fingerprint,payload FROM')&&sql.includes('WHERE key=$1'))return {rows:rows.has(args[0])?[cp(rows.get(args[0]))]:[]};
    if(sql.startsWith('SELECT key,fingerprint,payload FROM')&&sql.includes('left(key,$1)'))return {rows:[...rows].filter(([k])=>k.startsWith(args[1])).map(([k,v])=>({key:k,...cp(v)}))};
    if(sql.startsWith('INSERT INTO p22_stage26.receipts')||sql.startsWith('UPDATE p22_stage26.receipts SET fingerprint=')){
     rows.set(args[0],{fingerprint:args[1],payload:cp(args[2])});return {rows:[{fingerprint:args[1]}]};
    }
    if(sql.startsWith("UPDATE p22_stage26.iam_security_state SET recovery_status='READY'")){
     security.recovery_status='READY';return {rows:[{revision:'0'}]};
    }
    throw Error('UNEXPECTED_SQL:'+sql);
   }};
   try{return await fn(c);}catch(e){rows=new Map(before);security=old;throw e;}
  });tail=run.catch(()=>{});return run;
 }};
 const control={
  async openNormal(operationId){
   calls.open++;if(offline||remote)throw Error('GAS_UNAVAILABLE');
   remote={operationId,targetRef:'target',kind:'P22',principal:'machine',floor:cp(floor),binding:'normal-plane'};
   if(lostOpen){lostOpen=false;throw Error('LOST_OPEN_ACK');}return cp(remote);
  },
  async closeNormal(claim,receiptId){
   calls.close++;if(offline||digest(claim)!==digest(remote))throw Error('GAS_UNAVAILABLE');
   receipt={claim:cp(claim),outcome:'SETTLED',receiptId};remote=null;
   if(lostClose){lostClose=false;throw Error('LOST_CLOSE_ACK');}return cp(receipt);
  },
  async normalStatus(operationId){
   calls.status++;if(offline)throw Error('GAS_UNAVAILABLE');
   if(remote?.operationId===operationId)return {state:'ACTIVE',claim:cp(remote),receipt:null};
   if(receipt?.claim.operationId===operationId)return {state:'SETTLED',claim:cp(receipt.claim),receipt:cp(receipt)};
   throw Error('UNKNOWN_CLAIM');
  }
 };
 const readFloor=async h=>{if(digest(h)!==digest(floor))throw Error('FLOOR_MISMATCH');return {head:h};};
 const makePlane=()=>createNormalPlane({repository,expectedDatabase:'db',scope:'scope',epoch:'epoch',targetRef:'target',principal:'machine',
  control,readFloor,track:async fn=>({value:await fn(),error:null}),uuid:()=> 'operation-'+(++n)});
 const plane=makePlane();
 const ready=async()=>{await plane.initialize({head:floor,verifyVirgin:async()=>true});await plane.open();};
 const req={kind:'request',path:'/_iam/r1/resume/complete'};
 return {plane,makePlane,repository,calls,ready,req,readFloor,setFloor:h=>{floor=h;},setOffline:v=>{offline=v;},
  loseOpen:()=>{lostOpen=true;},loseClose:()=>{lostClose=true;},quarantine:()=>{security.recovery_status='QUARANTINED';},rows:()=>rows,failGate:(code,outcome)=>{gateFault={code,outcome};}};
}
test('normal login/protected operation and readiness do not call GAS7 when it is unavailable',async()=>{
 const f=fixture();await f.ready();f.setOffline(true);
 const before=cp(f.calls);
 assert.equal(await f.plane.readiness(),true);
 for(const path of ['enroll/challenge','enroll/complete','resume/challenge','resume/complete','session/logout','catalog/head','p22/content/v2/publish']){
  assert.equal(await f.plane.withFence({kind:'request',path:'/_iam/r1/'+path},async h=>{await f.readFloor(h);return 'OK';}),'OK');
 }
 assert.deepEqual(f.calls,before);
});
test('drain denies new requests, waits for actual settlement, then closes once',async()=>{
 const f=fixture();await f.ready();
 let enter,release;const entered=new Promise(r=>{enter=r;}),hold=new Promise(r=>{release=r;});
 const running=f.plane.withFence(f.req,async()=>{enter();await hold;return 7;});
 await entered;
 assert.deepEqual(await f.plane.close(),{state:'DRAINING'});
 assert.equal(f.calls.close,0);
 await assert.rejects(f.plane.withFence(f.req,async()=>99),/IAM_NORMAL_PLANE_CLOSED/);
 release();assert.equal(await running,7);
 assert.equal((await f.plane.close()).state,'CLOSED');assert.equal(f.calls.close,1);
 assert.equal(await f.plane.readiness(),false);
 f.setFloor(head(2));assert.equal((await f.plane.open()).head.sequence,2);
});
test('unknown local effect never releases the external fence',async()=>{
 const f=fixture();await f.ready();
 await assert.rejects(f.plane.withFence(f.req,async()=>{throw Error('UNKNOWN_EFFECT');}),/UNKNOWN_EFFECT/);
 assert.equal((await f.plane.close()).state,'DRAINING');
 assert.equal((await f.plane.close()).state,'DRAINING');assert.equal(f.calls.close,0);
 await assert.rejects(f.plane.withFence(f.req,async()=>true),/IAM_NORMAL_PLANE_CLOSED/);
});
test('lost open and close ACKs use exact status, never automatically resend',async()=>{
 const f=fixture();await f.plane.initialize({head:head(),verifyVirgin:async()=>true});f.loseOpen();
 await assert.rejects(f.plane.open(),/LOST_OPEN_ACK/);assert.equal((await f.plane.inspect()).state,'OPENING');
 await assert.rejects(f.plane.withFence(f.req,async()=>true),/IAM_NORMAL_PLANE_CLOSED/);
 assert.equal((await f.plane.reconcileOpen()).state,'OPEN');assert.equal(f.calls.open,1);
 f.loseClose();await assert.rejects(f.plane.close(),/LOST_CLOSE_ACK/);
 assert.equal((await f.plane.inspect()).state,'CLOSE_PENDING');assert.equal(f.calls.close,1);
 assert.equal((await f.plane.reconcileClose()).state,'CLOSED');assert.equal(f.calls.close,1);assert.equal(f.calls.status,2);
});
test('stale external floor and restored local READY cannot reopen',async()=>{
 const f=fixture();await f.ready();await f.plane.close();f.setFloor(head(2));await f.plane.open();await f.plane.close();
 f.setFloor(head(1));await assert.rejects(f.plane.open(),/IAM_NORMAL_HEAD_ROLLBACK/);
 assert.equal(await f.plane.readiness(),false);
 f.quarantine();await assert.rejects(f.plane.withFence(f.req,async()=>true),/IAM_RECOVERY_CLOSED/);
 await assert.rejects(f.plane.initialize({head:head(),verifyVirgin:async()=>true}),/IAM_NORMAL_GENESIS_REQUIRED/);
});
test('initial installation requires actual virgin proof, cannot overwrite gate',async()=>{
 const f=fixture();
 await assert.rejects(f.plane.initialize({head:head(),verifyVirgin:async()=>false}),/IAM_NORMAL_GENESIS_REQUIRED/);
 assert.equal((await f.plane.inspect()).initialized,false);
 await f.ready();
 await assert.rejects(f.plane.initialize({head:head(),verifyVirgin:async()=>true}),/IAM_NORMAL_GENESIS_REQUIRED/);
 assert.equal((await f.plane.inspect()).state,'OPEN');
});
test('verified local registration is pending, only one explicit submission, no raw credential fields',async()=>{
 const f=fixture();let now=1000;
 const p=createPendingEnrollment({repository:f.repository,clock:()=>now});
 const offer={purpose:'REGISTER',challengeId:'x'.repeat(43),issuer:'https://accounts.google.com',subject:'fixture',
  existingUid:null,product:'MASTER',iid:'device',publicKeySpki:'fixture-key',keyFingerprint:'a'.repeat(64),
  evidence:{product:'MASTER'},idToken:'forbidden',secret:'forbidden'};
 await f.repository.transaction(c=>p.store(offer,c));await f.repository.transaction(c=>p.store(offer,c));
 assert.equal((await p.list()).length,1);
 const stored=await p.begin(offer.challengeId);
 assert.equal(stored.existingUid,null);assert.equal(Object.hasOwn(stored,'idToken'),false);assert.equal(Object.hasOwn(stored,'secret'),false);
 await assert.rejects(p.begin(offer.challengeId),/IAM_PENDING_CONFLICT/);
 await p.submitted(offer.challengeId);assert.deepEqual(await p.list(),[]);
 assert.equal(f.calls.open+f.calls.close+f.calls.status,0);
});

test('two ordinary requests overlap and readiness remains current; drain waits for both',async()=>{
 const f=fixture();await f.ready();
 let e1,e2,r1,r2;
 const a=new Promise(r=>{e1=r;}),b=new Promise(r=>{e2=r;});
 const h1=new Promise(r=>{r1=r;}),h2=new Promise(r=>{r2=r;});
 const x=f.plane.withFence(f.req,async()=>{e1();await h1;return 1;});await a;
 const y=f.plane.withFence({kind:'request',path:'/_iam/r1/catalog/head'},async()=>{e2();await h2;return 2;});await b;
 assert.equal(await f.plane.readiness(),true);
 assert.equal((await f.plane.inspect()).active,true);
 await assert.rejects(f.plane.withFence({kind:'backup',action:'create'},async()=>true),/IAM_EFFECT_BUSY/);
 assert.equal((await f.plane.close()).state,'DRAINING');
 r1();assert.equal(await x,1);assert.equal((await f.plane.close()).state,'DRAINING');assert.equal(f.calls.close,0);
 r2();assert.equal(await y,2);assert.equal((await f.plane.close()).state,'CLOSED');assert.equal(f.calls.close,1);
});
test('unknown marker survives other settlement; no new admission or external close',async()=>{
 const f=fixture();await f.ready();
 let e,r;const entered=new Promise(x=>{e=x;}),hold=new Promise(x=>{r=x;});
 const running=f.plane.withFence(f.req,async()=>{e();await hold;return 1;});await entered;
 await assert.rejects(f.plane.withFence(f.req,async()=>{throw Error('UNCERTAIN');}),/UNCERTAIN/);
 assert.equal(await f.plane.readiness(),false);
 await assert.rejects(f.plane.withFence(f.req,async()=>true),/IAM_EFFECT_BUSY/);
 r();await running;assert.equal((await f.plane.close()).state,'DRAINING');assert.equal(f.calls.close,0);
});
test('foreign process cannot adopt or remove an in-flight marker',async()=>{
 const f=fixture();await f.ready();
 let e,r;const entered=new Promise(x=>{e=x;}),hold=new Promise(x=>{r=x;});
 const running=f.plane.withFence(f.req,async()=>{e();await hold;return 1;});await entered;
 const other=f.makePlane();
 assert.equal(await other.readiness(),false);
 await assert.rejects(other.withFence(f.req,async()=>true),/IAM_EFFECT_BUSY/);
 r();await running;assert.equal(await other.readiness(),true);
});
test('bounded ordinary admission; ninth does not execute and readiness remains true',async()=>{
 const f=fixture();await f.ready();const runs=[],releases=[];
 for(let i=0;i<8;i++){
  let e,r;const entered=new Promise(x=>{e=x;}),hold=new Promise(x=>{r=x;});releases.push(r);
  runs.push(f.plane.withFence(f.req,async()=>{e();await hold;return i;}));await entered;
 }
 let called=false;await assert.rejects(f.plane.withFence(f.req,async()=>{called=true;}),/IAM_EFFECT_BUSY/);
 assert.equal(called,false);assert.equal(await f.plane.readiness(),true);
 releases.forEach(r=>r());assert.deepEqual(await Promise.all(runs),[0,1,2,3,4,5,6,7]);
 assert.equal((await f.plane.inspect()).active,false);
});
test('exclusive request never overlaps ordinary admission',async()=>{
 const f=fixture();await f.ready();
 let e,r;const entered=new Promise(x=>{e=x;}),hold=new Promise(x=>{r=x;});
 const running=f.plane.withFence({kind:'request',path:'/_iam/r1/p22/content/v2/publish'},async()=>{e();await hold;return 1;});await entered;
 assert.equal(await f.plane.readiness(),false);
 await assert.rejects(f.plane.withFence(f.req,async()=>true),/IAM_EFFECT_BUSY/);
 r();await running;assert.equal(await f.plane.withFence(f.req,async()=>2),2);
});

test('short gate retries only acknowledged rollback and does not repeat request work',async()=>{
 const f=fixture();await f.ready();f.failGate('40001','ROLLED_BACK');let called=0;
 assert.equal(await f.plane.withFence(f.req,async()=>{called++;f.failGate('40P01','ROLLED_BACK');return 5;}),5);
 assert.equal(called,1);
 f.failGate('40001','UNKNOWN');
 await assert.rejects(f.plane.withFence(f.req,async()=>{called++;}),/FIXTURE_SQL_CONFLICT/);
 assert.equal(called,1);
});
test('core SQL conflict settlement requires the exact rollback ACK and explicit scope',async()=>{
 const err=code=>Object.assign(Error('conflict'),{code});
 for(const code of ['40001','40P01']){
  const e=err(code);
  const r=await trackNormalEffect(()=>trackGas7Transaction(async ack=>{ack('ROLLED_BACK');throw e;}),{allowKnownRollback:true});
  assert.equal(r.error.code,'IAM_EFFECT_BUSY');assert.equal(r.error.status,409);
 }
 for(const [ack,opt] of [['UNKNOWN',true],['ROLLED_BACK',false],['COMMITTED',true]]){
  await assert.rejects(trackNormalEffect(()=>trackGas7Transaction(async settle=>{settle(ack);throw err('40001');}),{allowKnownRollback:opt}),/conflict/);
 }
 await assert.rejects(trackNormalEffect(async()=>{throw err('40001');},{allowKnownRollback:true}),/conflict/);
 await assert.rejects(trackNormalEffect(async()=>{try{await trackGas7Transaction(async ack=>{ack('ROLLED_BACK');throw err('40001');});}catch{}throw err('40001');},{allowKnownRollback:true}),/conflict/);
});

test('automatic enrollment drains ordinary work, excludes operator and other cycles, verifies next floor',async()=>{
 const f=fixture();await f.ready();
 let entered,release;const e=new Promise(r=>{entered=r;}),hold=new Promise(r=>{release=r;});
 const request=f.plane.withFence(f.req,async()=>{entered();await hold;return 5;});await e;
 let workStarted=false;
 const cycle=f.plane.autoEnrollmentCycle(async owner=>{
  workStarted=true;await f.plane.assertClosed(owner);
  await assert.rejects(f.makePlane().open(),/IAM_NORMAL_AUTO_OWNED/);
  await assert.rejects(f.makePlane().assertClosed(),/IAM_NORMAL_AUTO_OWNED/);
  f.setFloor(head(2));
 });
 while((await f.plane.inspect()).state==='OPEN')await new Promise(r=>setTimeout(r,1));
 assert.equal(workStarted,false);assert.equal(f.calls.close,0);
 await assert.rejects(f.makePlane().close(),/IAM_NORMAL_AUTO_OWNED/);
 await assert.rejects(f.makePlane().autoEnrollmentCycle(async()=>{}),/IAM_NORMAL_PLANE_CLOSED/);
 await assert.rejects(f.plane.withFence(f.req,async()=>true),/IAM_NORMAL_PLANE_CLOSED/);
 release();assert.equal(await request,5);
 assert.equal((await cycle).head.sequence,2);
 assert.equal(workStarted,true);assert.equal(f.calls.close,1);assert.equal(f.calls.open,2);
 assert.equal((await f.plane.inspect()).autoOwner,undefined);assert.equal(await f.plane.readiness(),true);
});
test('automatic enrollment never opens a manually closed plane',async()=>{
 const f=fixture();await f.ready();await f.plane.close();
 let called=false;
 await assert.rejects(f.plane.autoEnrollmentCycle(async()=>{called=true;}),/IAM_NORMAL_PLANE_CLOSED/);
 assert.equal(called,false);assert.equal(f.calls.open,1);
});
test('unknown automatic publication leaves durable owner and never opens',async()=>{
 const f=fixture();await f.ready();let called=0;
 await assert.rejects(f.plane.autoEnrollmentCycle(async()=>{called++;throw Error('UNKNOWN_PUBLICATION');}),/UNKNOWN_PUBLICATION/);
 assert.equal(called,1);assert.equal(f.calls.open,1);
 const other=f.makePlane();assert.equal((await other.inspect()).state,'CLOSED');
 assert.ok((await other.inspect()).autoOwner);
 await assert.rejects(other.open(),/IAM_NORMAL_AUTO_OWNED/);
 await assert.rejects(other.autoEnrollmentCycle(async()=>{called++;}),/IAM_NORMAL_PLANE_CLOSED/);
 assert.equal(called,1);
});
test('lost automatic close/open acknowledgements reconcile by status, no repeated mutation',async()=>{
 const f=fixture();await f.ready();f.loseClose();f.loseOpen();let called=0;
 assert.equal((await f.plane.autoEnrollmentCycle(async()=>{called++;f.setFloor(head(2));})).head.sequence,2);
 assert.equal(called,1);assert.equal(f.calls.close,1);assert.equal(f.calls.open,2);assert.equal(f.calls.status,2);
});
test('unverified automatic close leaves durable owner; no submission or open',async()=>{
 const f=fixture();await f.ready();f.setOffline(true);let called=false;
 await assert.rejects(f.plane.autoEnrollmentCycle(async()=>{called=true;}),/GAS_UNAVAILABLE/);
 assert.equal(called,false);assert.equal(f.calls.close,1);assert.equal(f.calls.open,1);
 assert.equal((await f.plane.inspect()).state,'CLOSE_PENDING');
 assert.ok((await f.plane.inspect()).autoOwner);
});
test('automatic pending transition cannot select MASTER',async()=>{
 const f=fixture(),p=createPendingEnrollment({repository:f.repository,clock:()=>1000});
 const offer={purpose:'REGISTER',challengeId:'x'.repeat(43),issuer:'https://accounts.google.com',subject:'fixture',
  existingUid:null,product:'MASTER',iid:'device',publicKeySpki:'fixture-key',keyFingerprint:'a'.repeat(64),evidence:{product:'MASTER'}};
 await f.repository.transaction(c=>p.store(offer,c));
 await assert.rejects(p.begin(offer.challengeId,'CLIENT'),/IAM_PENDING_CONFLICT/);
 assert.equal((await p.list())[0].state,'PENDING');
});
