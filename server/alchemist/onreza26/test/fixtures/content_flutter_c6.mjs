import {createServer} from 'node:http';
import {once} from 'node:events';
import {Readable} from 'node:stream';
import {AdminV1} from '../../adapters/admin_v1.mjs';
import {handler} from '../../compute.mjs';
import {PostgresRepository} from '../../adapters/postgres.mjs';
import {CapsuleJobs} from '../../adapters/capsule_jobs.mjs';
import {ContentV2} from '../../adapters/content_v2.mjs';
import {CourseApi} from '../../adapters/course.mjs';
import {PackageAdmission} from '../../adapters/package_admission.mjs';
import {PackageMedia} from '../../adapters/package_media.mjs';
import {fail} from '../../core/security.mjs';
import {fixture} from '../support.mjs';
import {driveFixture} from './drive_capsule_v2.mjs';

if (process.env.P22_TEST_FLUTTER !== 'loopback-only') process.exit(2);
const sample=await fixture();
const audience='fixture-p22-app';
const ratings=process.env.P22_TEST_CLIENT_RATINGS==='1' && process.env.P22_TEST_V2_OFF!=='1';
if(ratings) sample.advance(Math.floor(Date.now()/1000)-sample.clock());
const repository=new PostgresRepository(sample.pool,{clock:sample.clock,googleAudience:audience,ownerSubjects:['c6-master'],adminV1:ratings});
const v2Enabled=process.env.P22_TEST_V2_OFF!=='1';
await repository.migrate(v2Enabled?{capsulesV2:true,adminV1:ratings}:{packageMedia:true});
const drive=driveFixture(sample.clock);
const store=async()=>drive.store;
const gate=new PackageAdmission(repository,{requireCommittedMedia:true});
const media=new PackageMedia(gate,store,sample.key);
const jobs=v2Enabled?new CapsuleJobs(repository,store):null;
const content=v2Enabled?new ContentV2(repository,gate,store):null;
const courses=new CourseApi(repository,gate,{capsuleJobs:jobs,contentV2:content});
const application=handler({env:{P22_SERVICE_MODE:'NORMAL'},repository,enabled:true,clock:sample.clock,sessionKey:sample.key,packageGate:gate,
 packageMedia:media,capsuleJobs:jobs,contentV2:content,courses,
 adminV1:ratings?new AdminV1(repository,{key:sample.key,eventsEnabled:true}):null,
 verifyGoogleIdentity:async token=>{
  if (!['c6-master','c6-client','c6-other'].includes(token)) fail('AUTH_REQUIRED',401);
  return {iss:'https://accounts.google.com',aud:audience,kind:'google-identity',sub:token,exp:sample.clock()+260};
 }});
const calls={};
let expiredReadPending=false,expiredReadStatus=null;
const server=createServer(async(req,res)=>{
 if (req.url==='/test-fixture/status') {
  res.writeHead(200,{'Content-Type':'application/json'});
  res.end(JSON.stringify({calls,drive:drive.counts,now:sample.clock()*1000,expiredReadStatus}));
  return;
 }
 if (req.url==='/test-fixture/bump-head') {
  const head=await repository.transaction(async db=>{
   const {rows:[current]}=await db.query("SELECT payload FROM p22_stage26.heads WHERE scope='client:public' FOR UPDATE");
   const snapshot=await repository.catalogSnapshot(db,current.payload);
   return repository.commitCatalogSnapshot(db,{...snapshot,catalogRevision:snapshot.catalogRevision+1});
  });
  res.end(JSON.stringify({head}));
  return;
 }
 if (req.url==='/test-fixture/expire') {
  sample.advance(901);
  expiredReadPending=true;
  res.end(JSON.stringify({now:sample.clock()*1000}));
  return;
 }
 if (req.url==='/test-fixture/slow-archive') {
  drive.state.archiveDelayMs=21000;
  res.end(JSON.stringify({enabled:true}));
  return;
 }
 if (req.url==='/test-fixture/revoke-client') {
  const {rows}=await sample.pool.query("SELECT s.sid FROM p22_stage26.sessions s JOIN p22_stage26.identities i USING(uid) WHERE i.subject='c6-client' AND NOT s.revoked");
  for (const row of rows) await repository.revoke(row.sid);
  res.end(JSON.stringify({revoked:rows.length>0}));
  return;
 }
 calls[req.url]=(calls[req.url]??0)+1;
 if (expiredReadPending && req.method==='POST' && req.url==='/_staging/transfer/read-chunk') {
  expiredReadPending=false;
  // The fake clock makes this one token expire after Dart has chosen it.
  // Receive the tiny test body here so an early 401 cannot race connection
  // close against Dart's socket write. The real handler still verifies the
  // original credentials and request, and the test checks its actual 401.
  const chunks=[];
  let length=0;
  for await (const chunk of req) {
   if ((length+=chunk.length)>8192) {res.writeHead(413);res.end();return;}
   chunks.push(chunk);
  }
  await application(Object.assign(Readable.from(chunks),{
   method:req.method,url:req.url,headers:req.headers,
  }),res);
  expiredReadStatus=res.statusCode;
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
