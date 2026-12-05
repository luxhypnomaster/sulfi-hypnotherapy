import {PostgresRepository} from '../../adapters/postgres.mjs';
import {verifySchemaTarget} from '../../core/schema_profile.mjs';
import contract from './SCHEMA_CONTRACT.json' with {type:'json'};
import {createRoleDocsStore} from './special_role_docs.mjs';
import {createSpecialRoleRegister} from './special_role_register.mjs';
import {createSpecialRolePublication} from './special_role_publication.mjs';
import {readSpecialRoleSnapshot,proveUnchangedSpecialScope,reconcileQuarantinedSpecialRoles} from './special_role_sql.mjs';
import {createStrictIamHandler} from './strict_runtime.mjs';
const err=code=>{throw Error(code)};
const expectedTables=contract.migrations.flatMap(m=>m.tables).sort();
const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const id=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
// Controlled composition. Full schema/authority/backup proofs are trusted
// internal ports; local READY is not startup permission.
export async function assertR1Inventory(c){
 const tables=(await c.query("SELECT tablename FROM pg_tables WHERE schemaname='p22_stage26' AND left(tablename,4)='iam_' ORDER BY tablename")).rows.map(r=>r.tablename);
 const legacy=(await c.query("SELECT 1 FROM information_schema.columns WHERE table_schema='p22_stage26' AND table_name='installations' AND column_name='uid'")).rows;
 if(JSON.stringify(tables)!==JSON.stringify(expectedTables)||legacy.length)err('IAM_R1_INVENTORY_MISMATCH');
}
export function createP22IamCandidate({mode,pool,expectedDatabase,scope,epoch,document,publicKey,signRecord,
 verifyCurrent,authorizePrepare,authorizeUse,verifyArchive,verifyFullRecovery,verifyStartup,runtime,applicationConfig=null,clock=()=>Date.now()}){
 if(mode!=='CONTROLLED'||!pool||typeof pool.connect!=='function'||!id(expectedDatabase)||!id(scope)||!id(epoch)||
  !runtime||!Array.isArray(runtime.ownerSubjects)||!runtime.ownerSubjects.length||
  [signRecord,verifyCurrent,authorizePrepare,authorizeUse,verifyArchive,verifyFullRecovery,verifyStartup,clock].some(f=>typeof f!=='function'))err('IAM_P22_CANDIDATE_CONFIG');
 const policy={ownerSubjects:[...runtime.ownerSubjects]};
 const actual=new PostgresRepository(pool,{expectedDatabase,clock:runtime.clock});
 const repository={transaction:fn=>actual.transaction(async c=>{
  await verifySchemaTarget(c,expectedDatabase);return fn(c);
 })};
 const store=createRoleDocsStore({...document,scope,epoch,publicKey});
 const register=createSpecialRoleRegister({scope,epoch,publicKey,signRecord,store,verifyCurrent,authorizePrepare,
  readSql:()=>repository.transaction(c=>readSpecialRoleSnapshot(c,policy)),
  readCommitted:async()=>err('REGISTER_SQL_RECEIPT_PATH_REQUIRED'),readArchive:verifyArchive,clock});
 const publication=createSpecialRolePublication({repository,register,policy,authorizeUse});
 const strict=createStrictIamHandler({...runtime,ownerSubjects:policy.ownerSubjects,repository,rolePublication:publication,applicationConfig,enabled:true,adminEnabled:true});
 let admitted=false,busy=false;
 async function check(){
  return repository.transaction(async c=>{
   await assertR1Inventory(c);
   const local=await readSpecialRoleSnapshot(c,policy);
   const ready=await register.assertReadyLocked({local,proveUnchanged:(a,b)=>proveUnchangedSpecialScope(c,a,b)});
   const evidence=await verifyStartup({client:c,database:expectedDatabase,scope,epoch,revision:local.revision,registerDigest:ready.digest});
   if(!evidence||evidence.database!==expectedDatabase||evidence.scope!==scope||evidence.epoch!==epoch||
    evidence.revision!==local.revision||evidence.registerDigest!==ready.digest||!hash(evidence.securityDigest)||
    evidence.pending!==false||evidence.verified!==true)err('IAM_R1_STARTUP_PROOF_REQUIRED');
   return true;
  });
 }
 // Explicit private startup admission; no auto-opening or DB writes.
 async function admit(){
  if(busy)err('IAM_R1_STARTUP_BUSY');
  admitted=false;busy=true;
  try{await check();admitted=true;return {status:'CONTROLLED_ADMITTED'};}
  finally{busy=false;}
 }
 async function readiness(){
  if(!admitted||busy)return false;
  try{await check();return admitted&&!busy;}catch{admitted=false;return false;}
 }
 const http=async(req,res)=>{
  if(!admitted||busy){res.writeHead(503,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end('{"error":"IAM_R1_NOT_ADMITTED"}');return;}
  return strict(req,res);
 };
 // Internal scheduler/operator ports, not HTTP routes. Restore target must
 // be externally isolated with old writers and in-flight work stopped.
 const refresh=async()=>publication.refresh();
 const reconcilePending=async op=>publication.reconcilePending(op);
 const restore=async archiveRef=>{
  if(busy)err('IAM_R1_STARTUP_BUSY');
  admitted=false;busy=true;
  try{return await reconcileQuarantinedSpecialRoles({repository,register,archiveRef,policy,verifyFullRecovery});}
  finally{busy=false;}
 };
 return Object.freeze({http,readiness,admit,refresh,reconcilePending,restore});
}
