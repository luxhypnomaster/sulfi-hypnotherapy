import test from 'node:test';
import assert from 'node:assert/strict';
import {PostgresRepository} from '../adapters/postgres.mjs';
import {schemaInventorySql,readMigration} from '../core/schema_profile.mjs';
import {greenfieldBaseProfile,readGreenfieldIamSql,greenfieldReceipt,readGreenfieldReceipt,assertVirginTarget,prepareNativeFirstStart,continueFirstActivation,validateFirstActivationProof} from '../research/iam/greenfield_target.mjs';
const binding={database:'db',scope:'scope',epoch:'epoch',targetRef:'target',operationId:'deploy',startupOperationId:'startup',installationAuthorizationRef:'actual-test-only',authorityDigest:'a'.repeat(64)};
async function fixture({occupied=false,actualDatabase='db',badScript=-1,missingTrigger=false}={}){
 const profile=greenfieldBaseProfile();
 const scripts=[...await Promise.all(profile.map(readMigration)),...await readGreenfieldIamSql()];
 const baseRows=profile.flatMap(m=>m.requires).map(key=>{const [kind,name,...definition]=key.split('|');return {kind,name,definition:definition.join('|')};});
 const tables=scripts.flatMap(sql=>[...sql.matchAll(/CREATE TABLE IF NOT EXISTS p22_stage26\.([a-z0-9_]+)/g)].map(m=>m[1])).sort();
 let state={occupied,applied:0,receipt:null},before;
 const calls=[];
 const clone=v=>JSON.parse(JSON.stringify(v));
 const client={async query(sql,args=[]){
  calls.push(sql);
  if(sql.startsWith('BEGIN ')){before=clone(state);return {rows:[]};}
  if(sql==='COMMIT')return {rows:[]};
  if(sql==='ROLLBACK'){state=before;return {rows:[]};}
  if(sql==='SELECT current_database() AS database')return {rows:[{database:actualDatabase}]};
  if(sql==='SELECT pg_advisory_xact_lock(2726001)')return {rows:[]};
  if(sql.includes('pg_catalog.pg_depend'))return {rows:[{occupied:state.occupied}]};
  const ix=scripts.indexOf(sql);
  if(ix>=0){if(ix===badScript)throw Error('DDL_FAILED');state.occupied=true;state.applied++;return {rows:[]};}
  if(sql.includes('INSERT INTO p22_stage26.admin_tracking'))return {rows:[]};
  if(sql===schemaInventorySql)return {rows:baseRows};
  if(sql.includes("FROM pg_tables WHERE schemaname='p22_stage26'"))return {rows:tables.map(tablename=>({tablename}))};
  if(sql.includes('FROM pg_catalog.pg_trigger'))return {rows:missingTrigger?[]:[
   {relation:'iam_installation_identity',name:'iam_keep_product',function:'iam_keep_product'},
   {relation:'snapshots',name:'p22_stage26_immutable',function:'prevent_snapshot_mutation'}]};
  if(sql.includes("FROM information_schema.columns WHERE"))return {rows:[]};
  if(sql.startsWith('SELECT 1 FROM p22_stage26.'))return {rows:sql.includes('.receipts ')&&state.receipt?[{one:1}]:[]};
  if(sql.startsWith('SELECT scope,started_ms FROM'))return {rows:[{scope:'client:public',started_ms:'1000'}]};
  if(sql.startsWith('SELECT scope,revision,recovery_status FROM'))return {rows:[{scope:'global',revision:'0',recovery_status:'QUARANTINED'}]};
  if(sql.startsWith('INSERT INTO p22_stage26.receipts(')){state.receipt={key:args[0],fingerprint:args[1],payload:clone(args[2])};return {rows:[{fingerprint:args[1]}]};}
  if(sql.startsWith('SELECT key,fingerprint,payload FROM'))return {rows:state.receipt?[clone(state.receipt)]:[]};
  throw Error('UNEXPECTED_SQL');
 },release(){}};
 const repository=new PostgresRepository({connect:async()=>client},{expectedDatabase:'db',clock:()=>1});
 return {repository,scripts,calls,state:()=>state,ddl:()=>calls.filter(q=>scripts.includes(q)),tamper:()=>{state.receipt.payload.database='other';}};
}
test('native first start applies only exact pinned 001,003–012 after lock and empty check; commit then readback',async()=>{
 const f=await fixture();let qualify=0;
 const installed=await prepareNativeFirstStart({repository:f.repository,expectedDatabase:'db',operationId:'startup',qualify:async(op,options)=>{
  qualify++;assert.equal(op,'startup');assert.deepEqual(options,{prepare:true});
  await f.repository.migrate({greenfield:binding});
  await f.repository.transaction(async c=>{await assertVirginTarget(c,{nativeReceipt:greenfieldReceipt(binding)});},{readOnly:true});
 }});
 assert.equal(installed,true);assert.equal(qualify,1);assert.equal(f.ddl().length,11);
 assert.deepEqual(f.ddl(),f.scripts);
 const lock=f.calls.indexOf('SELECT pg_advisory_xact_lock(2726001)');
 const clean=f.calls.findIndex((q,i)=>i>lock&&q.includes('pg_catalog.pg_depend'));
 assert.ok(lock>=0&&clean>lock&&f.calls.indexOf(f.scripts[0])>clean);
 assert.equal(f.state().receipt.payload.migrations.length,11);
 assert.equal(f.state().receipt.payload.startupOperationId,'startup');
 assert.ok(f.calls.lastIndexOf('COMMIT')>f.calls.indexOf(f.scripts[10]));
 const before=f.ddl().length;
 assert.equal(await prepareNativeFirstStart({repository:f.repository,expectedDatabase:'db',operationId:'startup',qualify:async()=>{throw Error('REPLAY');}}),false);
 assert.equal(f.ddl().length,before);
 await assert.rejects(f.repository.migrate({greenfield:binding}),/IAM_GREENFIELD_NOT_VIRGIN/);
 assert.equal(f.ddl().length,before);
});
test('unconfigured normal cold start does not query or invoke GAS7',async()=>{
 let called=0;
 assert.equal(await prepareNativeFirstStart({repository:{transaction:()=>{called++;throw Error('UNEXPECTED');}},expectedDatabase:'db',operationId:null,qualify:()=>{called++;}}),false);
 assert.equal(called,0);
});
test('occupied namespace, wrong database and wrong binding never issue DDL',async()=>{
 for(const [options,proof,error] of [[{occupied:true},binding,/IAM_GREENFIELD_NOT_VIRGIN/],[{actualDatabase:'other'},binding,/SCHEMA_TARGET_MISMATCH/],[{}, {...binding,database:'other'},/IAM_GREENFIELD_CONFIG/]]){
  const f=await fixture(options);
  await assert.rejects(f.repository.migrate({greenfield:proof}),error);assert.equal(f.ddl().length,0);
 }
});
test('failure during IAM DDL or missing trigger rolls the complete transaction back',async()=>{
 for(const options of [{badScript:8},{missingTrigger:true}]){
  const f=await fixture(options);
  await assert.rejects(f.repository.migrate({greenfield:binding}),/DDL_FAILED|IAM_GREENFIELD_TRIGGER_MISMATCH/);
  assert.equal(f.state().occupied,false);assert.equal(f.state().applied,0);assert.equal(f.state().receipt,null);
  assert.equal(f.calls.includes('COMMIT'),false);assert.equal(f.calls.includes('ROLLBACK'),true);
 }
});
test('native receipt is exact and actual readback refuses mismatch or tampering',async()=>{
 const f=await fixture();await f.repository.migrate({greenfield:binding});
 await f.repository.transaction(async c=>{
  assert.deepEqual(await readGreenfieldReceipt(c,{database:'db',scope:'scope',startupOperationId:'startup'}),greenfieldReceipt(binding));
  await assert.rejects(readGreenfieldReceipt(c,{startupOperationId:'wrong'}),/IAM_GREENFIELD_RECEIPT_MISMATCH/);
 },{readOnly:true});
 f.tamper();
 await assert.rejects(f.repository.transaction(c=>readGreenfieldReceipt(c,{database:'db'}),{readOnly:true}),/IAM_GREENFIELD_RECEIPT_MISMATCH/);
});

const firstProof={state:'AUTHORIZED',version:1,targetRef:'target',scope:'scope',epoch:'epoch',operationId:'deploy',
 commitSha:'c'.repeat(40),authorityDigest:'a'.repeat(64),deliveryEvidenceRef:'delivery',installationAuthorizationRef:'authorization',
 database:'db',startupOperationId:'startup',startupReceiptId:'startup',initializeOperationId:'initialize-'+'b'.repeat(64),deployReceiptId:'deploy-receipt',principal:'machine'};
function activationFixture(){
 let marker=null,local={state:'QUARANTINED',initialized:false},approval=true,settled=true,failInit=false,lostOpen=false;
 const head={scope:'scope',epoch:'epoch',sequence:1,digest:firstProof.authorityDigest,operationId:'genesis'};
 const calls={approval:0,reserve:0,initialize:0,verify:0,open:0,reconcile:0};
 const ports={inspect:async()=>({...local}),readMarker:async()=>marker,readReceipt:async()=>({operationId:'deploy'}),
  readApproval:async()=>{calls.approval++;return approval?firstProof:null;},
  reserve:async proof=>{calls.reserve++;if(marker)return null;return marker={version:1,state:'STARTED',proof};},
  initialize:async m=>{calls.initialize++;if(failInit)throw Error('UNKNOWN_INIT');local={state:'CLOSED',initialized:true,autoOwner:m.proof.initializeOperationId,head};},
  verifyInitialized:async(m,h)=>{calls.verify++;assert.equal(m.proof.initializeOperationId,firstProof.initializeOperationId);assert.deepEqual(h,head);if(!settled)throw Error('UNSETTLED');},
  open:async owner=>{calls.open++;assert.equal(owner,firstProof.initializeOperationId);local={...local,state:'OPENING'};if(lostOpen)throw Error('LOST_OPEN');finish();},
  reconcileOpen:async owner=>{calls.reconcile++;assert.equal(owner,firstProof.initializeOperationId);finish();},
  readiness:async()=>local.state==='OPEN'};
 function finish(){local={state:'OPEN',initialized:true,head};marker={...marker,state:'COMPLETE'};}
 return {run:()=>continueFirstActivation(ports),calls,ports,firstProof,local:()=>local,
  setApproval:v=>approval=v,setSettled:v=>settled=v,failInit:()=>failInit=true,lostOpen:()=>lostOpen=true,
  close:()=>local={state:'CLOSED',initialized:true,head},restore:()=>local={state:'QUARANTINED',initialized:true,head},
  marker:()=>marker};
}
test('R4C: pending provider settlement never reserves or initializes',async()=>{
 const f=activationFixture();f.setApproval(false);assert.equal(await f.run(),'WAIT');
 assert.equal(f.calls.reserve,0);assert.equal(f.calls.initialize,0);assert.equal(f.calls.open,0);
});
test('R4C: authorized exact delivery initializes once and reaches readiness',async()=>{
 const f=activationFixture();assert.equal(await f.run(),'COMPLETE');assert.equal(f.marker().state,'COMPLETE');
 assert.deepEqual(f.calls,{approval:1,reserve:1,initialize:1,verify:1,open:1,reconcile:0});
 assert.equal(await f.run(),'COMPLETE');assert.equal(f.calls.initialize,1);
});
test('R4C: intentionally closed after complete is never reopened on restart',async()=>{
 const f=activationFixture();await f.run();f.close();assert.equal(await f.run(),'COMPLETE');assert.equal(f.calls.open,1);
 assert.equal(f.local().state,'CLOSED');
});
test('R4C: ordinary pre-existing CLOSED and restored QUARANTINED never activate',async()=>{
 for(const mode of ['close','restore']){const f=activationFixture();f[mode]();assert.equal(await f.run(),'SKIP');assert.equal(f.calls.approval,0);assert.equal(f.calls.open,0);}
});
test('R4C: lost initialization result never replays the operation',async()=>{
 const f=activationFixture();f.failInit();await assert.rejects(f.run(),/UNKNOWN_INIT/);
 assert.equal(await f.run(),'HOLD');assert.equal(f.calls.initialize,1);assert.equal(f.calls.open,0);
});
test('R4C: committed local CLOSED waits for independent settlement and resumes only exact owner',async()=>{
 const f=activationFixture();f.setSettled(false);await assert.rejects(f.run(),/UNSETTLED/);
 assert.equal(f.local().state,'CLOSED');assert.equal(f.calls.open,0);
 f.setSettled(true);assert.equal(await f.run(),'COMPLETE');assert.equal(f.calls.initialize,1);assert.equal(f.calls.open,1);
});
test('R4C: lost OPEN ACK uses read-only reconciliation, never resends',async()=>{
 const f=activationFixture();f.lostOpen();assert.equal(await f.run(),'COMPLETE');
 assert.equal(f.calls.open,1);assert.equal(f.calls.reconcile,1);assert.equal(f.calls.initialize,1);
});
test('R4C: exact proof rejects wrong target, source, child, floor, subject and reused ID',()=>{
 assert.equal(validateFirstActivationProof(firstProof,{database:'db',commitSha:firstProof.commitSha}),firstProof);
 for(const [key,value] of [['targetRef','wrong'],['commitSha','d'.repeat(40)],['startupOperationId','other'],['authorityDigest','d'.repeat(64)],['principal','other'],['scope','wrong'],['epoch','wrong']])
  assert.throws(()=>validateFirstActivationProof({...firstProof,[key]:value},{[key]:firstProof[key]}),/IAM_FIRST_ACTIVATION_MISMATCH/);
 assert.throws(()=>validateFirstActivationProof({...firstProof,initializeOperationId:firstProof.operationId}),/IAM_FIRST_ACTIVATION_MISMATCH/);
});
test('R4C: two racing starts reserve exactly one initialization',async()=>{
 const f=activationFixture();const results=await Promise.all([f.run(),f.run()]);
 assert.ok(results.includes('COMPLETE'));assert.equal(f.calls.initialize,1);assert.equal(f.calls.open,1);
});
test('R4C: an unowned CLOSED marker or restored STARTED receipt cannot open',async()=>{
 const f=activationFixture();f.setSettled(false);await assert.rejects(f.run(),/UNSETTLED/);
 f.close();assert.equal(await f.run(),'SKIP');f.restore();assert.equal(await f.run(),'HOLD');
 assert.equal(f.calls.open,0);
});
