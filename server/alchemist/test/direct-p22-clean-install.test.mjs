import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cleanInstallOperations,checkCleanInstallPins} from '../../../scripts/alchemist/direct-p22-clean-install.mjs';
import {parseDirectDatabase,directDatabaseIdentityDigest} from '../../../scripts/alchemist/direct-db-binding.mjs';

const uri='postgres://fixture:fixture@localhost/fixture';
const expectedDigest=directDatabaseIdentityDigest(parseDirectDatabase(uri).identity);

function fixture(status=403,{authorized=true}={}){
 const events=[];
 const ops=cleanInstallOperations({
  connectionUri:uri,expectedDigest,
  makeClient:()=>({
   connection:{stream:{encrypted:true,authorized,getPeerCertificate:()=>({subjectaltname:'DNS:localhost'})}},
   connect:async()=>events.push('connected'),
   query:async sql=>events.push(sql.includes('ALTER SCHEMA')?'rename':'vault'),
   end:async()=>events.push('closed')
  }),
  request:async()=>({status,json:async()=>({error:'STAGING_WINDOW_CLOSED'})}),
  onStage:stage=>events.push(stage)
 });
 return {ops,events};
}

test('one-time maintenance rejects other sources and proof-only mode',()=>{
 const pins={candidate:'89be80b0b5f49080d9c29880ba19eafd6434a719',
  previousRef:'7e983d2a91658eb027dbcaf857db7b4020b85a25',previousLive:'e7715b77fb4003cf61632aeee0221d94288449b6'};
 checkCleanInstallPins(pins);
 assert.throws(()=>checkCleanInstallPins({...pins,probeOnly:true}),/DIRECT_CLEAN_PINS/);
 assert.throws(()=>checkCleanInstallPins({...pins,previousLive:'other'}),/DIRECT_CLEAN_PINS/);
});

test('preparation checks live writer fence before SQL, then restores ciphertext separately',async()=>{
 const {ops,events}=fixture();
 await ops.prepare(async()=>events.push('fenced'));
 await ops.restore();
 assert.deepEqual(events,['connected','fenced','rename','DIRECT_CLEAN_PREPARED','closed',
  'connected','vault','DIRECT_CLEAN_VAULT_RESTORED','closed']);
});

test('an open window, failed provider recheck or unverified TLS prevents SQL',async()=>{
 for(const [status,options,recheck,code] of [
  [200,{},async()=>{},'DIRECT_CLEAN_WRITER_FENCE'],
  [403,{},async()=>{throw Error('DIRECT_CLEAN_WRITER_FENCE');},'DIRECT_CLEAN_WRITER_FENCE'],
  [403,{authorized:false},async()=>{},'DIRECT_CLEAN_TLS_UNVERIFIED']
 ]){
  const {ops,events}=fixture(status,options);
  await assert.rejects(ops.prepare(recheck),{message:code});
  assert.deepEqual(events,['connected','closed']);
 }
});
