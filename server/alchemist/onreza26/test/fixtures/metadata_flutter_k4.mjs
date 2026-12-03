import {createServer} from 'node:http';
import {once} from 'node:events';
import {handler} from '../../compute.mjs';
import {PostgresRepository} from '../../adapters/postgres.mjs';
import {fail} from '../../core/security.mjs';
import {fixture} from '../support.mjs';

if (process.env.P22_TEST_FLUTTER !== 'loopback-only') process.exit(2);

const sample = await fixture();
await sample.repo.migrate({packageMedia:true});
const snapshot = sample.snapshot();
const base = snapshot.items[0];
snapshot.items = ['A','B','C'].map((id,index)=>({
 ...base,contentId:'material-'+id,revisionId:'release-'+id,sha256:id.toLowerCase().repeat(64),
 title:'Материал '+id,authorDisplayName:'Автор '+id,language:'ru',
 categoryIds:['training'],tags:['тег '+id],
 dependencies:index===1 ? [{contentId:'material-A',revisionId:'release-A',sha256:'a'.repeat(64)}] : [],
}));
await sample.repo.transaction(db=>sample.repo.commitCatalogSnapshot(db,snapshot));

const audience='fixture-p22-metadata';
const owners=['fixture-owner-a','fixture-owner-b'];
const repository=new PostgresRepository(sample.pool,{
 clock:sample.clock,googleAudience:audience,ownerSubjects:owners,
});
const application=handler({env:{P22_SERVICE_MODE:'NORMAL'},
 repository,sessionKey:sample.key,enabled:true,clock:sample.clock,packageMedia:{},
 verifyGoogleIdentity:async subject=>{
  if (![...owners,'fixture-reader'].includes(subject)) fail('AUTH_REQUIRED',401);
  return {iss:'https://accounts.google.com',aud:audience,sub:subject,
   kind:'google-identity',exp:sample.clock()+260};
 },
});
const server=createServer(async(req,res)=>{
 if(req.method==='GET' && req.url==='/fixture/status'){
  const {rows:[row]}=await sample.pool.query(`SELECT
   (SELECT version::int FROM p22_stage26.heads WHERE scope='client:public') AS revision,
   (SELECT count(*)::int FROM p22_stage26.receipts WHERE key LIKE 'catalog-metadata-batch:%') AS "batchReceipts",
   (SELECT count(*)::int FROM p22_stage26.snapshots) AS snapshots`);
  res.end(JSON.stringify(row));
  return;
 }
 if(req.method==='POST' && req.url==='/fixture/revoke-a'){
  const {rows}=await sample.pool.query(`SELECT s.sid FROM p22_stage26.sessions s
   JOIN p22_stage26.identities i USING(uid) WHERE i.subject=$1 AND NOT s.revoked`,[owners[0]]);
  for(const row of rows) await repository.revoke(row.sid);
  res.end(JSON.stringify({revoked:rows.length}));
  return;
 }
 await application(req,res);
});
server.listen(0,'127.0.0.1');
await once(server,'listening');
process.stdin.resume();
process.stdin.once('end',async()=>{
 server.closeAllConnections();
 await new Promise(resolve=>server.close(resolve));
 await sample.close();
});
console.log(JSON.stringify({port:server.address().port,now:sample.clock()*1000}));
