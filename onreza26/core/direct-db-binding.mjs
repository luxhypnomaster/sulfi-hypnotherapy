// Expected identity digest comes from the native, exclusive ONREZA attachment.
// The runtime password never leaves the installed environment. Explicit verified TLS
// is mandatory regardless of the URI's provider hint.
const check=(v,c)=>{if(!v)throw Error(c);};
import {createHash} from 'node:crypto';
import {checkServerIdentity} from 'node:tls';
// Verify the actual client-to-provider TLS socket, not the provider's internal hop.
export function verifyEndpointTls(client,host){
 try{
  const s=client.connection?.stream;
  return s?.encrypted===true&&s.authorized===true&&typeof s.getPeerCertificate==='function'&&checkServerIdentity(host,s.getPeerCertificate())===undefined;
 }catch{return false;}
}
export const backendTlsState=v=>v===true?'MATCH':v===false?'FALSE':v===null?'NULL':'UNKNOWN';
const fields=['version','host','port','database','user','tls'];
export const directDatabaseIdentityDigest=v=>createHash('sha256').update(JSON.stringify(fields.map(k=>v[k]))).digest('hex');
const code='DIRECT_DB_RUNTIME_URI_INVALID';
export function parseDirectDatabase(uri){
 try{
  check(typeof uri==='string'&&uri.length>0&&uri.length<=8192&&!/[\s\u0000-\u001f\u007f]/.test(uri)&&!uri.includes('#'),code);
  const u=new URL(uri),port=u.port?Number(u.port):5432;
  check(['postgres:','postgresql:'].includes(u.protocol)&&u.hostname&&u.username&&u.password&&u.pathname.length>1&&Number.isInteger(port)&&port>0&&port<=65535,code);
  const pairs=[...u.searchParams];
  check(new Set(pairs.map(([k])=>k)).size===pairs.length&&pairs.every(([k,v])=>k==='sslmode'?['require','verify-ca','verify-full'].includes(v):k==='connection_limit'&&/^[1-9][0-9]{0,9}$/.test(v)&&Number(v)<=2147483647),code);
  const identity={version:1,host:u.hostname.toLowerCase(),port,database:decodeURIComponent(u.pathname.slice(1)),user:decodeURIComponent(u.username),tls:'verify-full'};
  const password=decodeURIComponent(u.password);
  check([identity.database,identity.user,password].every(v=>v.length>0&&!/[\u0000-\u001f\u007f]/.test(v)),code);
  return {identity,password};
 }catch{throw Error(code);}
}
export function verifyDirectDatabase(uri,expected){
 check(typeof expected==='string'&&/^[a-f0-9]{64}$/.test(expected),'DIRECT_DB_RUNTIME_BINDING_REQUIRED');
 const actual=parseDirectDatabase(uri),v=actual.identity;
 check(directDatabaseIdentityDigest(v)===expected,'DIRECT_DB_RUNTIME_BINDING_MISMATCH');
 return {identity:v,options:{host:v.host,port:v.port,database:v.database,user:v.user,password:actual.password,ssl:{rejectUnauthorized:true},options:'',max:2,connectionTimeoutMillis:5000,idleTimeoutMillis:1000}};
}
export async function verifyDirectSql(pool,identity){
 const c=await pool.connect();let begun=false,broken=false;
 try{
  if(!verifyEndpointTls(c,identity.host)){broken=true;throw Error('DIRECT_DB_RUNTIME_ENDPOINT_TLS');}
  await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');begun=true;
  const r=(await c.query("SELECT current_database() AS database, current_user AS role, session_user AS login, current_setting('transaction_read_only') AS readonly, (SELECT ssl FROM pg_catalog.pg_stat_ssl WHERE pid=pg_backend_pid()) AS tls")).rows;
  check(r.length===1&&r[0].database===identity.database&&r[0].role===identity.user&&r[0].login===identity.user&&r[0].readonly==='on','DIRECT_DB_RUNTIME_SQL_IDENTITY');
  await c.query('ROLLBACK');begun=false;
  return {backendTls:backendTlsState(r[0].tls)};
 }finally{
  if(begun)try{await c.query('ROLLBACK');}catch{broken=true;}
  c.release(broken);
 }
}
