// Exact runtime orchestration with controlled SQL/Google ports; no production writes.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {checkDirectHead} from '../research/iam/direct_authority.mjs';
const source=readFileSync(new URL('../research/iam/direct_p22_runtime.mjs',import.meta.url),'utf8').replace(/^import .*$/gm,'').replace(/^export /gm,'');
const stable=v=>Array.isArray(v)?v.map(stable):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])])):v;
const digest=v=>createHash('sha256').update(JSON.stringify(stable(v))).digest('hex');
const owner={role:'OWNER',subject:'owner',blocked:false};
const head={scope:'s',epoch:'e',sequence:1,digest:'a'.repeat(64),operationId:'genesis'};
function fixture({occupied=false,mode='QUARANTINED',bad=false,docsDown=false,updateFails=false}={}){
 let state={revision:'0',recovery_status:mode},rows=new Map(),ddl=0,updates=0,available=!docsDown;
 const copy=v=>JSON.parse(JSON.stringify(v));
 const schema=b=>({version:1,...b,migrations:['pinned']});
 const c={async query(sql,args=[]){
  if(sql.includes('pg_advisory_xact_lock'))return {rows:[]};
  if(sql.startsWith('SELECT fingerprint,payload'))return {rows:rows.has(args[0])?[copy(rows.get(args[0]))]:[]};
  if(sql.startsWith('SELECT revision,recovery_status'))return {rows:[copy(state)]};
  if(sql.startsWith('INSERT INTO p22_stage26.receipts')||sql.startsWith('UPDATE p22_stage26.receipts')){
   rows.set(args[0],{fingerprint:args[1],payload:copy(args[2])});return {rows:[{fingerprint:args[1]}]};
  }
  if(sql.startsWith('UPDATE p22_stage26.iam_security_state')){state.recovery_status='READY';return {rows:[{revision:'0'}]};}
  throw Error('UNEXPECTED_SQL');
 }};
 class PostgresRepository{
  async transaction(fn){const before=copy([...rows]),old=copy(state);try{return await fn(c);}catch(e){rows=new Map(before);state=old;throw e;}}
  async migrate({greenfield}){if(occupied)throw Error('REPLAY');ddl++;occupied=true;const p=schema(greenfield);rows.set('iam:greenfield-schema:v1',{fingerprint:digest(p),payload:p});}
 }
 if(occupied){const p=schema({database:'db',scope:'s',epoch:'e',targetRef:'t',operationId:'old',startupOperationId:'old-start',installationAuthorizationRef:'old-proof',authorityDigest:head.digest});rows.set('iam:greenfield-schema:v1',{fingerprint:digest(p),payload:p});}
 const reader={async readCurrent(){if(!available)throw Error('DOCS_OFFLINE');return {head,record:{previous:'0'.repeat(64),authority:{accounts:[owner]}}};}};
 const deps={PostgresRepository,verifySchemaTarget:async()=>{},digest,secret:()=>Buffer.alloc(32),parseOwnerSubjects:JSON.parse,
  createStagingMediaConfig:()=>({sourceStore:()=>{throw Error('UNEXPECTED_MEDIA');}}),
  createGas7AuthorityReader:()=>reader,createGas7R1Bindings:()=>({}),checkDirectHead,
  createDirectAuthority:({acceptHead})=>({withCurrent:async(_p,f)=>{const s=await reader.readCurrent();await acceptHead(s.head,s.record.previous);return f();}}),
  createStrictIamHandler:()=>()=>{},assertR1Inventory:async()=>{if(bad)throw Error('BAD_INVENTORY');},
  emptyGreenfieldNamespace:async()=>!occupied,greenfieldReceipt:schema,assertVirginTarget:async()=>{if(bad)throw Error('NOT_VIRGIN');},
  assertGreenfieldTriggers:async()=>{},advanceDirectSchema:async()=>{updates++;if(updateFails)throw Error('UPDATE_FAIL');}};
 const create=Function(...Object.keys(deps),source+'\nreturn createDirectP22Runtime;')(...Object.values(deps));
 const make=()=>create({P22_ENVIRONMENT:'staging',P22_BACKUP:'disabled',P22_GOOGLE_OWNER_SUBJECTS:'["owner"]'},{pool:{},expectedDatabase:'db',authorityConfig:{documentId:'1CoUcj9w8ckWN7CvphAKUH0Zi-PTUhk7G7zoyQuH0jN4',scope:'s',epoch:'e',targetRef:'t'},runtime:{}});
 return {make,ddl:()=>ddl,updates:()=>updates,state:()=>state.recovery_status,offline:()=>{available=false;}};
}
test('DIRECT empty DB migrates once and restarts without GAS7',async()=>{
 const f=fixture(),a=f.make();assert.equal(await a.readiness(),false);
 await a.admit();assert.equal(f.ddl(),1);assert.equal(f.state(),'READY');assert.equal(await a.readiness(),true);
 const b=f.make();await b.admit();assert.equal(f.ddl(),1);assert.equal(await b.readiness(),true);
 f.offline();assert.equal(await b.readiness(),false);
});
test('DIRECT adopts only known virgin committed schema, never repeats DDL',async()=>{
 const f=fixture({occupied:true});const a=f.make();await a.admit();assert.equal(f.ddl(),0);assert.equal(await a.readiness(),true);
});
test('DIRECT does not reopen unknown READY or corrupt occupied schema',async()=>{
 for(const opts of [{occupied:true,mode:'READY'},{occupied:true,bad:true},{docsDown:true}]){
  const f=fixture(opts),a=f.make();await assert.rejects(a.admit());assert.equal(f.ddl(),0);assert.equal(await a.readiness(),false);
 }
});

test('DIRECT schema update failure does not admit or commit the initial READY state',async()=>{
 const f=fixture({occupied:true,updateFails:true}),a=f.make();
 await assert.rejects(a.admit(),/UPDATE_FAIL/);
 assert.equal(f.updates(),1);
 assert.equal(f.state(),'QUARANTINED');
 assert.equal(await a.readiness(),false);
});
test('DIRECT does not invoke schema update before authority and initial proof checks',async()=>{
 for(const opts of [{occupied:true,mode:'READY'},{occupied:true,bad:true},{docsDown:true}]){
  const f=fixture(opts),a=f.make();await assert.rejects(a.admit());assert.equal(f.updates(),0);
 }
});
