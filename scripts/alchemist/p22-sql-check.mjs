// Read-only SQL route: no DDL, DML, advisory writer claim, secret output
// or inference of prior-writer fencing from a momentary session snapshot.
import {verifyEndpointTls,backendTlsState} from './direct-db-binding.mjs';
export async function inspectStage1Sql({database,connectionUri,exclusiveAttachment,databaseBinding},{makeClient,hash,allowOccupied=false,allowBackendTlsTermination=false,inspectAdmission=null}){
 const fail=code=>{throw Error(code)},check=(x,c)=>{if(!x)fail(c)};
 check(exclusiveAttachment===true,'SQL_ATTACHMENT_NOT_EXCLUSIVE');
 check(typeof database==='string'&&database.length>0&&typeof connectionUri==='string'&&typeof makeClient==='function'&&typeof hash==='function','SQL_BINDING_REQUIRED');
 let u;try{u=new URL(connectionUri)}catch{fail('SQL_URI_INVALID')}
 check(['postgres:','postgresql:'].includes(u.protocol)&&u.hostname&&u.username&&u.password&&!u.hash&&decodeURIComponent(u.pathname.slice(1))===database,'SQL_BINDING_CONFLICT');
 const pairs=[...u.searchParams];
 // connection_limit is a provider pool hint. This probe uses one Client,
 // not a pool; validate the hint but never forward it or URI options to pg.
 check(pairs.length<=2&&new Set(pairs.map(([k])=>k)).size===pairs.length&&pairs.every(([k,v])=>
  k==='sslmode'?['require','verify-ca','verify-full'].includes(v):
  k==='connection_limit'&&/^[1-9][0-9]{0,9}$/.test(v)&&Number(v)<=2147483647),'SQL_URI_OPTIONS_UNSUPPORTED');
 const port=u.port?Number(u.port):5432;check(Number.isInteger(port)&&port>=1&&port<=65535,'SQL_URI_INVALID');
 const client=makeClient({host:u.hostname,port,user:decodeURIComponent(u.username),password:decodeURIComponent(u.password),database,
  ssl:{rejectUnauthorized:true},options:'',application_name:'p22-stage1-readonly',connectionTimeoutMillis:10000,query_timeout:10000,statement_timeout:5000});
 let begun=false,phase='connect',result;
 try{
  await client.connect();phase='read';
  if(allowBackendTlsTermination===true)check(verifyEndpointTls(client,u.hostname),'SQL_ENDPOINT_TLS_UNVERIFIED');
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');begun=true;
  const identity=(await client.query("SELECT current_database() AS database, current_setting('transaction_read_only') AS readonly, (SELECT ssl FROM pg_catalog.pg_stat_ssl WHERE pid=pg_backend_pid()) AS tls")).rows;
  check(Array.isArray(identity)&&identity.length===1&&identity[0]&&typeof identity[0]==='object','SQL_IDENTITY_RESULT_UNKNOWN');
  const row=identity[0],dbState=row.database===database?'MATCH':typeof row.database==='string'?'MISMATCH':'UNKNOWN',
   roState=row.readonly==='on'?'MATCH':row.readonly==='off'?'OFF':'UNKNOWN',
   tlsState=row.tls===true?'MATCH':row.tls===false?'FALSE':row.tls===null?'NULL':'UNKNOWN';
  // Legacy diagnostic retains its strict backend condition. DIRECT accepts
  // the OWNER-approved verified endpoint boundary and reports backend TLS separately.
  check(dbState==='MATCH'&&roState==='MATCH'&&(tlsState==='MATCH'||allowBackendTlsTermination===true),
   'SQL_IDENTITY_DB_'+dbState+'_RO_'+roState+'_TLS_'+tlsState);
  const occupied=(await client.query("SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace n JOIN pg_catalog.pg_depend d ON d.refclassid='pg_catalog.pg_namespace'::regclass AND d.refobjid=n.oid WHERE n.nspname='p22_stage26' UNION ALL SELECT 1 FROM pg_catalog.pg_class r JOIN pg_catalog.pg_namespace n ON n.oid=r.relnamespace WHERE n.nspname='p22_stage26') AS occupied")).rows;
  check(occupied.length===1&&typeof occupied[0].occupied==='boolean','SQL_NAMESPACE_UNKNOWN');
  const sessions=(await client.query("SELECT count(*)::text AS count FROM pg_catalog.pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND backend_type='client backend'")).rows;
  check(sessions.length===1&&/^(0|[1-9][0-9]{0,9})$/.test(sessions[0].count),'SQL_ACTIVITY_UNKNOWN');
  const admission=inspectAdmission===null?undefined:await inspectAdmission(client);
  await client.query('ROLLBACK');begun=false;
  result={state:occupied[0].occupied&&!allowOccupied?'BLOCKED':'PASS',code:occupied[0].occupied?(allowOccupied?'SQL_READONLY_OCCUPIED_SNAPSHOT':'SQL_NAMESPACE_OCCUPIED'):'SQL_READONLY_VIRGIN_SNAPSHOT',databaseIdentity:'MATCH',transport:'TLS_VERIFIED',backendTls:backendTlsState(row.tls),readOnly:true,namespace:occupied[0].occupied?'OCCUPIED':'EMPTY',otherClientSessions:Number(sessions[0].count),exclusiveAttachment:true,bindingDigest:hash(databaseBinding),priorWriterFence:'NOT_ATTESTED',isolation:'NOT_ATTESTED',...(admission===undefined?{}:{admission})};
 }catch(e){
  const code=e?.code;
  if(['EAI_AGAIN','ENOTFOUND','ECONNREFUSED','ETIMEDOUT','ENETUNREACH','EHOSTUNREACH','ECONNRESET'].includes(code))fail('SQL_TRANSPORT_'+code);
  if(['CERT_HAS_EXPIRED','UNABLE_TO_VERIFY_LEAF_SIGNATURE','SELF_SIGNED_CERT_IN_CHAIN','DEPTH_ZERO_SELF_SIGNED_CERT','ERR_TLS_CERT_ALTNAME_INVALID'].includes(code))fail('SQL_TLS_VERIFICATION_FAILED');
  if(['28P01','28000'].includes(code))fail('SQL_AUTHENTICATION_DENIED');
  if(['SQL_IDENTITY_RESULT_UNKNOWN','SQL_NAMESPACE_UNKNOWN','SQL_ACTIVITY_UNKNOWN','SQL_ENDPOINT_TLS_UNVERIFIED'].includes(e?.message)||
   /^SQL_IDENTITY_DB_(MATCH|MISMATCH|UNKNOWN)_RO_(MATCH|OFF|UNKNOWN)_TLS_(MATCH|FALSE|NULL|UNKNOWN)$/.test(e?.message??''))fail(e.message);
  fail(phase==='connect'?'SQL_CONNECT_UNKNOWN':'SQL_READ_UNKNOWN');
 }finally{
  try{if(begun)await client.query('ROLLBACK')}catch{/* no write in this transaction */}
  try{await client.end()}catch{if(result)fail('SQL_CLOSE_UNKNOWN')}
 }
 return result;
}
