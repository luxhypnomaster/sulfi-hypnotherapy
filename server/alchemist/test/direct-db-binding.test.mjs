import test from 'node:test';
import assert from 'node:assert/strict';
import {parseDirectDatabase,verifyDirectDatabase,verifyDirectSql,directDatabaseIdentityDigest} from '../../../scripts/alchemist/direct-db-binding.mjs';
const uri='postgresql://test:p%40ss@db.example:5432/db?sslmode=require&connection_limit=5';
const identity={version:1,host:'db.example',port:5432,database:'db',user:'test',tls:'verify-full'};
const raw=directDatabaseIdentityDigest(identity);
test('runtime uses actual password and exact provider identity with verified TLS',()=>{
 assert.deepEqual(parseDirectDatabase(uri).identity,identity);
 assert.equal(directDatabaseIdentityDigest(parseDirectDatabase(uri.replace('p%40ss','other')).identity),raw);
 const a=verifyDirectDatabase('postgres://test:new%40password@DB.EXAMPLE/db?sslmode=require',raw);
 assert.deepEqual(a.identity,identity);assert.equal(a.options.password,'new@password');assert.deepEqual(a.options.ssl,{rejectUnauthorized:true});
 assert.equal(Object.hasOwn(a.options,'connectionString'),false);
});
test('runtime rejects missing binding and endpoint or user drift before opening SQL',()=>{
 for(const bad of [undefined,'{}','bad'])assert.throws(()=>verifyDirectDatabase(uri,bad),/DIRECT_DB_RUNTIME_BINDING_REQUIRED/);
 for(const changed of [uri.replace('db.example','else.example'),uri.replace('5432','5433'),uri.replace('/db?','/other?'),uri.replace('test:','other:')])assert.throws(()=>verifyDirectDatabase(changed,raw),/DIRECT_DB_RUNTIME_BINDING_MISMATCH/);
});
test('runtime rejects unsafe and ambiguous URI options',()=>{
 for(const changed of [uri.replace('require','disable'),uri+'&sslmode=require',uri+'&options=bad','not-a-uri'])assert.throws(()=>verifyDirectDatabase(changed,raw),/^Error: DIRECT_DB_RUNTIME_URI_INVALID$/);
});
function pool(row,{encrypted=true,authorized=true,subjectaltname='DNS:db.example'}={}){const calls=[];return {calls,connect:async()=>({connection:{stream:{encrypted,authorized,getPeerCertificate:()=>({subjectaltname})}},query:async sql=>{calls.push(sql);return {rows:[row]};},release:broken=>calls.push(broken?'destroy':'release')})};}
const actual={database:'db',role:'test',login:'test',readonly:'on',tls:true};
test('SQL proof performs only read-only transaction and closes it before admission',async()=>{
 const p=pool(actual);await verifyDirectSql(p,identity);assert.match(p.calls[0],/^BEGIN .* READ ONLY$/);assert.match(p.calls[1],/^SELECT /);assert.deepEqual(p.calls.slice(2),['ROLLBACK','release']);
});
test('incorrect SQL role or database closes transaction and prevents admission',async()=>{
 for(const change of [{database:'other'},{role:'other'},{login:'other'},{readonly:'off'}]){
  const p=pool({...actual,...change});await assert.rejects(verifyDirectSql(p,identity),/DIRECT_DB_RUNTIME_SQL_IDENTITY/);assert.deepEqual(p.calls.slice(2),['ROLLBACK','release']);
 }
});

test('provider endpoint TLS must be encrypted, trusted and match the pinned host',async()=>{
 for(const opts of [{encrypted:false},{authorized:false},{subjectaltname:'DNS:wrong.example'}]){
  const p=pool(actual,opts);await assert.rejects(verifyDirectSql(p,identity),/DIRECT_DB_RUNTIME_ENDPOINT_TLS/);assert.deepEqual(p.calls,['destroy']);
 }
});
test('backend TLS is diagnostic only after endpoint TLS and SQL identity are verified',async()=>{
 for(const [tls,backendTls] of [[true,'MATCH'],[false,'FALSE'],[null,'NULL'],[undefined,'UNKNOWN']]){
  const p=pool({...actual,tls});assert.deepEqual(await verifyDirectSql(p,identity),{backendTls});assert.deepEqual(p.calls.slice(2),['ROLLBACK','release']);
 }
});
