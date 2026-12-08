import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {finishGreenfieldGenesis} from '../../../scripts/alchemist/greenfield-genesis.mjs';
const record={state:'ACTIVE',sequence:1,operationId:'fixture-genesis'};
const initial={state:'INSPECTED',commissioningMode:'MVP_MANUAL',complete:true,sourceConfigured:true,profilePresent:true,nonceMissing:false,registryState:'UNINITIALIZED',bootstrapPresent:true,sourceSha:'a'.repeat(40),providerReadPresent:true,providerWritePresent:false};
function fixture(overrides={}){
 const calls=[];
 const args={record,targetRef:'fixture-target',observed:initial,
  bootstrap:async q=>{calls.push(['bootstrap',q]);return {ok:true,status:200,result:{sequence:1,digest:createHash('sha256').update(JSON.stringify(record)).digest('hex'),operationId:record.operationId}};},
  inspect:async()=>{calls.push(['inspect']);return {...initial,registryState:'ACTIVE'};},...overrides};
 return {args,calls};
}
test('approved virgin genesis invokes only exact pinned record and checks readback',async()=>{
 const f=fixture();const r=await finishGreenfieldGenesis(f.args);
 assert.equal(r.genesis,'CREATED');assert.equal(r.observed.registryState,'ACTIVE');
 assert.deepEqual(f.calls,[['bootstrap',{targetRef:'fixture-target',record}],['inspect']]);
});
test('existing verified ACTIVE is never rewritten',async()=>{
 const f=fixture({observed:{...initial,registryState:'ACTIVE'}});
 assert.equal((await finishGreenfieldGenesis(f.args)).genesis,'ALREADY_ACTIVE');assert.deepEqual(f.calls,[]);
});
test('incomplete or wrong commissioning state cannot bootstrap',async()=>{
 for(const observed of [{...initial,complete:false},{...initial,commissioningMode:'MVP_OWNER_ONLY'},{...initial,bootstrapPresent:false},{...initial,registryState:'UNKNOWN'}]){
  const f=fixture({observed});await assert.rejects(finishGreenfieldGenesis(f.args),/GAS7_GENESIS_/);assert.deepEqual(f.calls,[]);
 }
});
test('unknown mutation or mismatched receipt is never retried',async()=>{
 for(const result of [null,{ok:false,status:409},{ok:true,status:200,result:{sequence:1,digest:'wrong',operationId:record.operationId}}]){
  let writes=0,reads=0;const f=fixture({bootstrap:async()=>{writes++;return result;},inspect:async()=>{reads++;}});
  await assert.rejects(finishGreenfieldGenesis(f.args),/GAS7_GENESIS_RECEIPT_UNKNOWN/);assert.equal(writes,1);assert.equal(reads,0);
 }
 let writes=0;const f=fixture({bootstrap:async()=>{writes++;throw Error('transport unknown');}});
 await assert.rejects(finishGreenfieldGenesis(f.args),/transport unknown/);assert.equal(writes,1);
});
test('mismatched or unknown final readback stays blocked',async()=>{
 for(const after of [{...initial},{...initial,registryState:'ACTIVE',sourceSha:'b'.repeat(40)},{...initial,registryState:'ACTIVE',providerReadPresent:false},{...initial,registryState:'ACTIVE',complete:false}]){
  const f=fixture({inspect:async()=>after});await assert.rejects(finishGreenfieldGenesis(f.args),/GAS7_GENESIS_READBACK_UNKNOWN/);assert.equal(f.calls.length,1);
 }
});
