import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectStage1Sql} from '../../../scripts/alchemist/p22-sql-check.mjs';
async function sqlCases(inspect){
 const ok=(x,m='assertion')=>{if(!x)throw Error(m)},eq=(a,b)=>ok(a===b,'expected '+b+' got '+a);
 const reject=async(fn,code)=>{let e;try{await fn()}catch(x){e=x}eq(e?.message,code)};
 const uri='postgresql://fixture:PRIVATE_MARKER@fixture.invalid:5432/fixture_db?sslmode=require';
 function fixture({occupied=false,wrongDatabase=false,tls=true,readonly='on',connectError=null,exclusive=true,connectionUri=uri,readError=false,identityRows=null}={}){
  const calls=[];let closed=false,config;
  const makeClient=c=>{config=c;return {async connect(){if(connectError)throw Object.assign(Error('PRIVATE_MARKER'),{code:connectError})},
   async query(sql){calls.push(sql);if(sql.startsWith('BEGIN')||sql==='ROLLBACK')return {rows:[]};if(readError)throw Error('PRIVATE_MARKER');
    if(sql.includes('current_setting'))return {rows:identityRows??[{database:wrongDatabase?'foreign':'fixture_db',readonly,tls}]};
    if(sql.includes('pg_depend'))return {rows:[{occupied}]};
    if(sql.includes('pg_stat_activity'))return {rows:[{count:'2'}]};
    throw Error('unexpected SQL')},async end(){closed=true}}};
  return {run:()=>inspect({database:'fixture_db',connectionUri,exclusiveAttachment:exclusive,databaseBinding:{fixture:true}},{makeClient,hash:()=> 'a'.repeat(64)}),calls,get config(){return config},get closed(){return closed}};
 }
 const cases=[],test=(name,fn)=>cases.push({name,fn});
 test('exact direct TLS read-only snapshot, no inferred isolation/fence',async()=>{const f=fixture(),v=await f.run();eq(v.state,'PASS');eq(v.namespace,'EMPTY');eq(v.otherClientSessions,2);eq(v.priorWriterFence,'NOT_ATTESTED');eq(v.isolation,'NOT_ATTESTED');eq(f.config.ssl.rejectUnauthorized,true);eq(f.calls[0],'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');eq(f.calls.at(-1),'ROLLBACK');ok(f.calls.slice(1,-1).every(s=>s.startsWith('SELECT ')));ok(f.closed&&!JSON.stringify(v).includes('PRIVATE_MARKER'))});
 test('occupied namespace stays blocked, no mutation or reset',async()=>{const f=fixture({occupied:true});eq((await f.run()).code,'SQL_NAMESPACE_OCCUPIED');eq(f.calls.at(-1),'ROLLBACK')});
 test('wrong database, read-write transaction or backend TLS false rejected with separate statuses',async()=>{for(const [opts,code] of [[{wrongDatabase:true},'SQL_IDENTITY_DB_MISMATCH_RO_MATCH_TLS_MATCH'],[{tls:false},'SQL_IDENTITY_DB_MATCH_RO_MATCH_TLS_FALSE'],[{readonly:'off'},'SQL_IDENTITY_DB_MATCH_RO_OFF_TLS_MATCH'],[{wrongDatabase:true,tls:false,readonly:'off'},'SQL_IDENTITY_DB_MISMATCH_RO_OFF_TLS_FALSE']]){const f=fixture(opts);await reject(f.run,code);ok(f.closed);eq(f.calls.at(-1),'ROLLBACK');ok(!f.calls.some(s=>s.includes('pg_depend')))}});
 test('missing or malformed SQL identity evidence stays blocked and redacted',async()=>{for(const [opts,code] of [[{tls:null},'SQL_IDENTITY_DB_MATCH_RO_MATCH_TLS_NULL'],[{identityRows:[{database:'PRIVATE_MARKER',readonly:'PRIVATE_MARKER',tls:'PRIVATE_MARKER'}]},'SQL_IDENTITY_DB_MISMATCH_RO_UNKNOWN_TLS_UNKNOWN'],[{identityRows:[{}]},'SQL_IDENTITY_DB_UNKNOWN_RO_UNKNOWN_TLS_UNKNOWN'],[{identityRows:[]},'SQL_IDENTITY_RESULT_UNKNOWN'],[{identityRows:[null]},'SQL_IDENTITY_RESULT_UNKNOWN']]){const f=fixture(opts);await reject(f.run,code);ok(f.closed);eq(f.calls.at(-1),'ROLLBACK');ok(!f.calls.some(s=>s.includes('pg_depend')))}});
 test('transport and credential failures redacted and distinct',async()=>{for(const [connectError,code] of [['EAI_AGAIN','SQL_TRANSPORT_EAI_AGAIN'],['28P01','SQL_AUTHENTICATION_DENIED'],['ERR_TLS_CERT_ALTNAME_INVALID','SQL_TLS_VERIFICATION_FAILED']]){const f=fixture({connectError});await reject(f.run,code);ok(f.closed);eq(f.calls.length,0)}});
 test('nonexclusive attachment and insecure or arbitrary URI options denied before connection',async()=>{const f=fixture({exclusive:false});await reject(f.run,'SQL_ATTACHMENT_NOT_EXCLUSIVE');eq(f.config,undefined);for(const q of ['sslmode=disable','sslmode=no-verify','sslrootcert=/tmp/file','options=x','sslmode=require&sslmode=require']){const f=fixture({connectionUri:uri.split('?')[0]+'?'+q});await reject(f.run,'SQL_URI_OPTIONS_UNSUPPORTED');eq(f.config,undefined)}});
 test('provider connection_limit accepted as inert hint with strict TLS',async()=>{for(const q of ['sslmode=require&connection_limit=1','connection_limit=10&sslmode=verify-full','connection_limit=5']){const f=fixture({connectionUri:uri.split('?')[0]+'?'+q});eq((await f.run()).state,'PASS');eq(f.config.ssl.rejectUnauthorized,true);eq(f.config.connection_limit,undefined);eq(f.config.connectionString,undefined);eq(f.config.options,'');eq(f.calls.at(-1),'ROLLBACK');ok(f.closed)}});
 test('invalid or repeated connection_limit and mixed unsafe options rejected',async()=>{for(const q of ['connection_limit=0','connection_limit=-1','connection_limit=1.5','connection_limit=01','connection_limit=','connection_limit=2147483648','connection_limit=1&connection_limit=2','connection_limit=1&sslmode=disable','connection_limit=1&options=x','connection_limit=1&sslmode=require&sslmode=require']){const f=fixture({connectionUri:uri.split('?')[0]+'?'+q});await reject(f.run,'SQL_URI_OPTIONS_UNSUPPORTED');eq(f.config,undefined)}});
 test('read errors never echo raw credential and rollback',async()=>{const f=fixture({readError:true});await reject(f.run,'SQL_READ_UNKNOWN');eq(f.calls.at(-1),'ROLLBACK');ok(f.closed)});
 const out=[];for(const c of cases){try{await c.fn();out.push({name:c.name,pass:true})}catch(e){out.push({name:c.name,pass:false,error:e.message})}}return out;
}
test('P22 direct SQL read-only route',async t=>{for(const r of await sqlCases(inspectStage1Sql))await t.test(r.name,()=>assert.ok(r.pass,r.error))});
