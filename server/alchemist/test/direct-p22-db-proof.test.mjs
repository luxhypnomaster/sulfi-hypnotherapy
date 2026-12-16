import test from 'node:test';
import assert from 'node:assert/strict';
import {createScopedMaterializer,proveScopedDatabase} from '../../../scripts/alchemist/direct-p22-db-proof.mjs';
const target={projectId:'00000000-0000-4000-8000-000000000001',environmentId:'00000000-0000-4000-8000-000000000002',serviceId:'00000000-0000-4000-8000-000000000003',branch:'deploy/task26-hobby-context'};
const scope={workspaceId:'00000000-0000-4000-8000-000000000004',workspaceEnvironmentId:'00000000-0000-4000-8000-000000000005',sourceId:'00000000-0000-4000-8000-000000000006',workspaceBindingGeneration:'7'};
const context={...scope,productId:target.projectId,productEnvironmentId:target.environmentId,serviceId:target.serviceId,selectionSource:'EXPLICIT',sourceRef:null};
const uri='postgresql://test:p%40ss@db.example:5432/db?sslmode=require&connection_limit=5';
const equivalent='postgres://test:p%40ss@DB.EXAMPLE/db?connection_limit=5&sslmode=require';
const material={database:'db',connectionUri:uri,exclusiveAttachment:true};
const cfg={database:'db',databaseValue:null,databaseScope:scope};
const key='P22_STAGE26_DATABASE_URL';
function fixture({value=equivalent,status=200,materializeStatus=status,change={},secretKeys=[key],snapshotChange={}}={}){
 const requests=[];
 const materialize=createScopedMaterializer({target,credential:'fixture',fetcher:async(url,options)=>{
  const body=JSON.parse(options.body);requests.push({url,body});assert.equal(options.headers['X-API-Key'],'fixture');assert.equal(options.method,'POST');assert.equal(options.redirect,'error');
  const response=url.endsWith('/resolve')?{protocolVersion:'execution-context-v3',context}:{protocolVersion:'execution-context-v3',context:{...context,...change},variables:{[key]:value},secretKeys,snapshot:{source:'DESIRED_STATE',deploymentId:null,fingerprint:'v1:'+'a'.repeat(64),resolvedAt:'2026-12-16T00:00:00Z',...snapshotChange}};
  return {status:url.endsWith('/resolve')?status:materializeStatus,text:async()=>JSON.stringify(response)};
 }});return {materialize,requests};
}
test('visible scoped value matches semantically without requesting materialization',async()=>{
 const f=fixture();assert.equal((await proveScopedDatabase({...cfg,databaseValue:equivalent},material,f)).connectionUri,equivalent);assert.equal(f.requests.length,0);
});
test('masked value uses exact desired EXEC scope and actual URI for SQL probe',async()=>{
 const f=fixture();const actual=await proveScopedDatabase(cfg,material,f);assert.equal(actual.connectionUri,equivalent);
 assert.deepEqual(f.requests,[{url:'https://api.onreza.ru/v1/projects/'+target.projectId+'/execution-context/resolve',body:{environment:target.environmentId,serviceId:target.serviceId,sourceRef:null,selectionSource:'EXPLICIT'}},{url:'https://api.onreza.ru/v1/projects/'+target.projectId+'/execution-context/materialize',body:{environmentId:target.environmentId,serviceId:target.serviceId,sourceRef:null,purpose:'EXEC',selectionSource:'EXPLICIT'}}]);
});
test('unavailable materialization is not a mismatch or success',async()=>{
 for(const status of [401,403,404,429,503]){
  await assert.rejects(proveScopedDatabase(cfg,material,fixture({status})),new RegExp('^Error: DIRECT_DB_SCOPED_RESOLVE_HTTP_'+status+'
 await assert.rejects(proveScopedDatabase(cfg,material,{materialize:async()=>{throw Error('sensitive fixture')}}),/^Error: DIRECT_DB_SCOPED_VALUE_UNAVAILABLE$/);
});
test('wrong scope, generation, source or snapshot cannot authorize DB access',async()=>{
 for(const change of [{serviceId:scope.sourceId},{productEnvironmentId:scope.sourceId},{workspaceBindingGeneration:'8'},{sourceId:target.serviceId},{sourceRef:'other'}])await assert.rejects(proveScopedDatabase(cfg,material,fixture({change})),/DIRECT_DB_SCOPED_CONTEXT_CONFLICT/);
 await assert.rejects(proveScopedDatabase(cfg,material,fixture({snapshotChange:{source:'DEPLOYMENT'}})),/DIRECT_DB_SCOPED_CONTEXT_CONFLICT/);
});
test('actual mismatch distinguishes host, port, db, credentials and security options',async()=>{
 for(const value of [uri.replace('db.example','else.example'),uri.replace(':5432',':5433'),uri.replace('/db?','/other?'),uri.replace('test:','other:'),uri.replace('p%40ss','other'),uri.replace('require','verify-full'),uri.replace('&connection_limit=5','')])await assert.rejects(proveScopedDatabase(cfg,material,fixture({value})),/DIRECT_DB_SCOPED_VALUE_MISMATCH/);
});
test('unsafe, malformed or unsupported actual URI is refused without printing it',async()=>{
 for(const value of [uri.replace('require','disable'),uri+'&sslmode=require',uri+'&options=bad','*****','postgres://test:bad@db.example/db#secret'])await assert.rejects(proveScopedDatabase(cfg,material,fixture({value})),/^Error: DIRECT_DB_SCOPED_VALUE_INVALID$/);
});
));
  await assert.rejects(proveScopedDatabase(cfg,material,fixture({materializeStatus:status})),new RegExp('^Error: DIRECT_DB_SCOPED_MATERIALIZE_HTTP_'+status+'
 await assert.rejects(proveScopedDatabase(cfg,material,{materialize:async()=>{throw Error('sensitive fixture')}}),/^Error: DIRECT_DB_SCOPED_VALUE_UNAVAILABLE$/);
});
test('wrong scope, generation, source or snapshot cannot authorize DB access',async()=>{
 for(const change of [{serviceId:scope.sourceId},{productEnvironmentId:scope.sourceId},{workspaceBindingGeneration:'8'},{sourceId:target.serviceId},{sourceRef:'other'}])await assert.rejects(proveScopedDatabase(cfg,material,fixture({change})),/DIRECT_DB_SCOPED_CONTEXT_CONFLICT/);
 await assert.rejects(proveScopedDatabase(cfg,material,fixture({snapshotChange:{source:'DEPLOYMENT'}})),/DIRECT_DB_SCOPED_CONTEXT_CONFLICT/);
});
test('actual mismatch distinguishes host, port, db, credentials and security options',async()=>{
 for(const value of [uri.replace('db.example','else.example'),uri.replace(':5432',':5433'),uri.replace('/db?','/other?'),uri.replace('test:','other:'),uri.replace('p%40ss','other'),uri.replace('require','verify-full'),uri.replace('&connection_limit=5','')])await assert.rejects(proveScopedDatabase(cfg,material,fixture({value})),/DIRECT_DB_SCOPED_VALUE_MISMATCH/);
});
test('unsafe, malformed or unsupported actual URI is refused without printing it',async()=>{
 for(const value of [uri.replace('require','disable'),uri+'&sslmode=require',uri+'&options=bad','*****','postgres://test:bad@db.example/db#secret'])await assert.rejects(proveScopedDatabase(cfg,material,fixture({value})),/^Error: DIRECT_DB_SCOPED_VALUE_INVALID$/);
});
));
 }
 for(const opts of [{value:''},{secretKeys:[]}])await assert.rejects(proveScopedDatabase(cfg,material,fixture(opts)),/^Error: DIRECT_DB_SCOPED_MATERIALIZE_SECRET_MISSING$/);
 await assert.rejects(proveScopedDatabase(cfg,material,{materialize:async()=>{throw Error('sensitive fixture')}}),/^Error: DIRECT_DB_SCOPED_VALUE_UNAVAILABLE$/);
});
test('wrong scope, generation, source or snapshot cannot authorize DB access',async()=>{
 for(const change of [{serviceId:scope.sourceId},{productEnvironmentId:scope.sourceId},{workspaceBindingGeneration:'8'},{sourceId:target.serviceId},{sourceRef:'other'}])await assert.rejects(proveScopedDatabase(cfg,material,fixture({change})),/DIRECT_DB_SCOPED_CONTEXT_CONFLICT/);
 await assert.rejects(proveScopedDatabase(cfg,material,fixture({snapshotChange:{source:'DEPLOYMENT'}})),/DIRECT_DB_SCOPED_CONTEXT_CONFLICT/);
});
test('actual mismatch distinguishes host, port, db, credentials and security options',async()=>{
 for(const value of [uri.replace('db.example','else.example'),uri.replace(':5432',':5433'),uri.replace('/db?','/other?'),uri.replace('test:','other:'),uri.replace('p%40ss','other'),uri.replace('require','verify-full'),uri.replace('&connection_limit=5','')])await assert.rejects(proveScopedDatabase(cfg,material,fixture({value})),/DIRECT_DB_SCOPED_VALUE_MISMATCH/);
});
test('unsafe, malformed or unsupported actual URI is refused without printing it',async()=>{
 for(const value of [uri.replace('require','disable'),uri+'&sslmode=require',uri+'&options=bad','*****','postgres://test:bad@db.example/db#secret'])await assert.rejects(proveScopedDatabase(cfg,material,fixture({value})),/^Error: DIRECT_DB_SCOPED_VALUE_INVALID$/);
});

test('native EXEC transport and malformed responses are redacted and phase-specific',async()=>{
 for(const [fetcher,code] of [
  [async()=>{throw Error('private credential');},'TRANSPORT'],
  [async()=>({status:200,text:async()=>'{private response'}),'RESPONSE_INVALID'],
  [async()=>({status:200,text:async()=> 'x'.repeat(2097153)}),'RESPONSE_LIMIT']
 ]){
  const materialize=createScopedMaterializer({target,credential:'fixture',fetcher});
  await assert.rejects(proveScopedDatabase(cfg,material,{materialize}),new RegExp('^Error: DIRECT_DB_SCOPED_RESOLVE_'+code+'$'));
 }
});
