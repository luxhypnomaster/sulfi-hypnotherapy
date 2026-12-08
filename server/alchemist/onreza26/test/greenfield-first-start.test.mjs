import test from 'node:test';
import assert from 'node:assert/strict';
import {PostgresRepository} from '../adapters/postgres.mjs';
import {schemaInventorySql,readMigration} from '../core/schema_profile.mjs';
import {greenfieldBaseProfile,readGreenfieldIamSql,greenfieldReceipt,readGreenfieldReceipt,assertVirginTarget,prepareNativeFirstStart} from '../research/iam/greenfield_target.mjs';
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
