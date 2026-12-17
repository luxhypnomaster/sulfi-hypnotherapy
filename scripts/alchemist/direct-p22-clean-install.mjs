import {readFileSync} from 'node:fs';
import {verifyDirectDatabase,verifyEndpointTls} from './direct-db-binding.mjs';

export function checkCleanInstallPins({probeOnly,candidate,previousRef,previousLive}){
 if(!probeOnly && previousLive==='e7715b77fb4003cf61632aeee0221d94288449b6'){
  if(candidate==='89be80b0b5f49080d9c29880ba19eafd6434a719' &&
     previousRef==='7e983d2a91658eb027dbcaf857db7b4020b85a25')return 'prepare';
  if(candidate==='2968f95c82d24e4c6c4e6b2b60bbbc21deb5f182' &&
     previousRef==='89be80b0b5f49080d9c29880ba19eafd6434a719')return 'prepared';
 }
 throw Error('DIRECT_CLEAN_PINS');
}

const closedWindowUrl='https://protocol22-staging-protokol22.onreza.app/_staging/catalog/sql-head';
const stageErrors=new Set([
 'TARGET_MISMATCH','BUSY','ALREADY_PREPARED','OTHER_SESSION','SCHEMA_CHANGED',
 'VAULT_CONFLICT','RENAME_FAILED','TARGET_NOT_READY_OR_VAULT_OCCUPIED','VAULT_VERIFY_FAILED'
]);

export function cleanInstallOperations({makeClient,connectionUri,expectedDigest,onStage,
 request=fetch}){
 const {identity,options}=verifyDirectDatabase(connectionUri,expectedDigest);

 async function execute(file,stage,before){
  const sql=readFileSync(new URL(file,import.meta.url),'utf8');
  const db=makeClient({...options,statement_timeout:8000,query_timeout:10000});
  let connected=false;
  try{
   await db.connect();
   connected=true;
   if(!verifyEndpointTls(db,identity.host))throw Error('DIRECT_CLEAN_TLS_UNVERIFIED');
   if(before)await before();
   // This single DO statement preserves transactional DDL and commits atomically.
   await db.query(sql);
   onStage(stage);
  }catch(e){
   if(/^DIRECT_[A-Z0-9_]+$/.test(e?.message))throw e;
   if(stageErrors.has(e?.message))throw Error('DIRECT_CLEAN_'+e.message);
   if(!connected)throw Error('DIRECT_CLEAN_CONNECTION_FAILED');
   throw Error(stage+'_OUTCOME_UNKNOWN');
  }finally{await db.end();}
 }

 return {
  prepare:recheck=>execute('./sql/p22-clean-prepare.sql','DIRECT_CLEAN_PREPARED',async()=>{
   let response, body;
   try {
    response=await request(closedWindowUrl,{method:'POST',body:'{}',
     headers:{'Content-Type':'application/json','Cache-Control':'no-store'},
     redirect:'error',signal:AbortSignal.timeout(10000)});
    body=await response.json();
   }catch{throw Error('DIRECT_CLEAN_WRITER_FENCE');}
   if(response.status!==403 || body?.error!=='STAGING_WINDOW_CLOSED')
    throw Error('DIRECT_CLEAN_WRITER_FENCE');
   await recheck();
  }),
  restore:()=>execute('./sql/p22-clean-vault.sql','DIRECT_CLEAN_VAULT_RESTORED')
 };
}
