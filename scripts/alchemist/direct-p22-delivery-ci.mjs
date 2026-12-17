import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {target,createReadTransport,inspectDatabase} from './p22-preflight.mjs';
import {inspectStage1Sql} from './p22-sql-check.mjs';
import {createDirectDelivery} from './direct-p22-delivery.mjs';
import {parseDirectDatabase,directDatabaseIdentityDigest} from './direct-db-binding.mjs';
import {cleanInstallOperations, checkCleanInstallPins} from './direct-p22-clean-install.mjs';
import {inspectDirectAdmission,compareReference} from './p22-sql-admit-audit.mjs';
const e=process.env,temp=e.RUNNER_TEMP;
const check=(v,c)=>{if(!v)throw Error(c);};
const sha=x=>typeof x==='string'&&/^[a-f0-9]{40}$/.test(x);
let report={version:1,mode:'DIRECT-P22',state:'BLOCKED'},reference={state:'PG17_NOT_RUN'};
if(temp){try{reference=JSON.parse(readFileSync(join(temp,'direct-p22','PG17_REFERENCE.json'),'utf8'));}catch{}}
try{
 check(e.GITHUB_REPOSITORY==='luxhypnomaster/sulfi-hypnotherapy'&&e.GITHUB_REF==='refs/heads/main'&&
  e.GITHUB_REF_PROTECTED==='true'&&e.GITHUB_ACTOR==='luxhypnomaster'&&e.GITHUB_TRIGGERING_ACTOR==='luxhypnomaster'&&
  e.GITHUB_EVENT_NAME==='workflow_dispatch'&&e.GITHUB_WORKFLOW_REF==='luxhypnomaster/sulfi-hypnotherapy/.github/workflows/alchemist-server-deploy.yml@refs/heads/main'&&temp,'DIRECT_TRUSTED_MAIN');
 const {P22_SOURCE_SHA:candidate,P22_PREVIOUS_REF:previousRef,P22_PREVIOUS_LIVE:previousLive}=e;
 const probeOnly=e.DIRECT_DB_PROBE_ONLY==='true',failedAudit=probeOnly&&candidate===previousRef;
 const clean=e.DIRECT_CLEAN_SCHEMA==='true';
 const cleanPhase=clean?checkCleanInstallPins({probeOnly,candidate,previousRef,previousLive}):null;
 let cleanOperations;
 const sourceRoot=join(process.cwd(),'p22source');
 check([candidate,previousRef,previousLive].every(sha),'DIRECT_SOURCE_PIN');
 const config=e.P22_ONREZA_CONFIG_TOKEN,reader=e.P22_ONREZA_READER_TOKEN||config,gh=e.DIRECT_GITHUB_TOKEN;
 delete e.P22_ONREZA_CONFIG_TOKEN;delete e.P22_ONREZA_READER_TOKEN;delete e.DIRECT_GITHUB_TOKEN;
 check(typeof gh==='string'&&gh.length>0,'DIRECT_GIT_CREDENTIAL');
 const wait=()=>new Promise(r=>setTimeout(r,10000));
 const read=createReadTransport({fetcher:fetch,credentials:{reader,config},wait:n=>new Promise(r=>setTimeout(r,n*1000)),timeoutSignal:n=>AbortSignal.timeout(n)});
 const path='/git/ref/heads/'+target.branch,update='/git/refs/heads/'+target.branch;
 async function git(method,p,body){
  check(method==='GET'&&p===path||!probeOnly&&method==='PATCH'&&p===update&&body?.sha===candidate&&body?.force===false,'DIRECT_GIT_TARGET');
  const r=await fetch('https://api.github.com/repos/luxhypnomaster/sulfi-hypnotherapy'+p,{method,headers:{Authorization:'Bearer '+gh,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28','Content-Type':'application/json'},
   ...(body===undefined?{}:{body:JSON.stringify(body)}),redirect:'error',signal:AbortSignal.timeout(20000)});
  check(r.status===200,'DIRECT_GIT_READ_OR_WRITE_FAILED');
  const raw=await r.text();check(raw.length<=65536,'DIRECT_GIT_RESPONSE');return JSON.parse(raw);
 }
 const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
 const {Client}=createRequire(join(temp,'p22-sql-tool','package.json'))('pg');
 let expectedDigest=null;
 if(!probeOnly||failedAudit){
  const source=readFileSync(join(process.cwd(),'p22source/onreza26/core/direct-db-pin.mjs'),'utf8');
  expectedDigest=/^export const expectedDatabaseIdentityDigest='([a-f0-9]{64})';$/m.exec(source)?.[1];
  check(expectedDigest,'DIRECT_DB_RUNTIME_BINDING_REQUIRED');
 }
 const sqlCheck=cfg=>inspectDatabase(read,'config',null,hash,async material=>{
  const provider=parseDirectDatabase(material.connectionUri);
  check(provider.identity.database===cfg.database&&material.database===cfg.database,'DIRECT_DB_PROVIDER_IDENTITY_MISMATCH');
  const databaseIdentityDigest=directDatabaseIdentityDigest(provider.identity);
  if(cfg.databaseValue!==null&&cfg.databaseValue!==undefined&&cfg.databaseValue!==''){
   check(directDatabaseIdentityDigest(parseDirectDatabase(cfg.databaseValue).identity)===databaseIdentityDigest,'DIRECT_DB_SCOPED_VALUE_MISMATCH');
  }
  if(!probeOnly||failedAudit)check(databaseIdentityDigest===expectedDigest,'DIRECT_DB_RUNTIME_BINDING_MISMATCH');
  const sql=await inspectStage1Sql(material,{makeClient:x=>new Client(x),hash,allowOccupied:true,allowBackendTlsTermination:true,
   inspectAdmission:failedAudit?async c=>{
    const admission=await inspectDirectAdmission(c,{sourceRoot,expected:cfg.profileBinding,expectedRole:provider.identity.user});
    admission.reference=compareReference(admission,reference);
    // Preserve the read-only snapshot even if a subsequent provider read changes.
    report.admission=admission;
    return admission;
   }:null});
  if(clean)cleanOperations=cleanInstallOperations({
   makeClient:options=>new Client(options),connectionUri:material.connectionUri,expectedDigest,
   onStage:stage=>{report.maintenanceStage=stage;console.log(stage);}
  });
  return {...sql,databaseIdentityDigest};
 });
 async function ready(){
  const r=await fetch('https://protocol22-staging-protokol22.onreza.app/readyz',{method:'GET',headers:{'Cache-Control':'no-cache'},redirect:'error',signal:AbortSignal.timeout(15000)});
  const raw=await r.text();check(raw.length<=8192,'DIRECT_READY_RESPONSE');return {status:r.status,body:JSON.parse(raw)};
 }
 const result=await createDirectDelivery({candidate,previousRef,previousLive,read,git,sqlCheck,ready,wait,probeOnly,
  prepareClean:cleanPhase==='prepare'?recheck=>cleanOperations.prepare(recheck):null,
  usePreparedSchema:cleanPhase==='prepared',
  restoreVault:clean?()=>cleanOperations.restore():null}).run();
 report={...report,...result};
 if(failedAudit){console.log(result.state);if(result.state!=='DB_SCHEMA_AUDIT_COMPLETE')process.exitCode=78;}
 else console.log(probeOnly?'DIRECT_DB_PROVIDER_PROOF_PASS':'DIRECT_P22_READY');
}catch(error){
 report.code=typeof error?.message==='string'&&/^(DIRECT_|SQL_|DATABASE_|CREDENTIAL_|HTTP_|TRANSPORT_|RESPONSE_)[A-Z0-9_]{1,100}$/.test(error.message)?error.message:'DIRECT_EXECUTION_UNKNOWN';
 console.error(report.code);process.exitCode=78;
}finally{
 if(!report.admission&&reference.state!=='PG17_NOT_RUN')report.reference=compareReference({},reference);
 if(temp){const out=join(temp,'direct-p22');mkdirSync(out,{recursive:true,mode:0o700});writeFileSync(join(out,'P22_DIRECT.json'),JSON.stringify(report,null,2),{mode:0o600});}
}
