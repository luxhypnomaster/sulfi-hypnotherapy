import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import test from 'node:test';
import {handler} from '../compute.mjs';
import light from '../light.nrz-fn.mjs';
import {adminV1Routes} from '../adapters/admin_v1.mjs';
import {backupActions} from '../adapters/backup_service.mjs';
import {PackageAdmission} from '../adapters/package_admission.mjs';
import {PackageMedia,packageMediaRoutes} from '../adapters/package_media.mjs';
import {digest} from '../core/contracts.mjs';
import {driveProbeControl,driveProbePath} from '../core/drive_probe_control.mjs';
import {driveRotationPin,driveRotationPinPath} from '../core/drive_rotation_pin.mjs';
import {migrationOperation} from '../core/staging_migration.mjs';
import wire from './fixtures/service-mode-wire.json' with {type:'json'};
import {fixture} from './support.mjs';

const userRoutes=[
 ...['session/restore','session/google','catalog/sql-head','catalog/snapshot','catalog/publish-committed',
  'catalog/metadata-preview','catalog/metadata-apply','catalog/metadata-batch-preview','catalog/metadata-batch-apply',
  'admin/overview','admin/installation','course/get','course/publish','course/admit','course/install','course/publish-v2',
  'transfer/admit','transfer/status','transfer/cancel','transfer/file'].map(route=>'/_staging/'+route),
 ...['capabilities','upload-plan','download-plan','course-admit','prepare','publish','install'].map(x=>'/_staging/content/v2/'+x),
 ...['submit','status','run'].map(x=>'/_staging/capsules/v2/'+x),
 ...Array.from(packageMediaRoutes).map(x=>'/_staging/transfer/'+x),
 ...Array.from(backupActions).map(x=>'/_staging/admin/backup/'+x),
 ...adminV1Routes.keys(),
];
const lightRoutes=['/_staging/session/check','/_staging/catalog/head'];

async function compute(app,url,{method='POST',authorization,body,onRead}={}) {
 let status,headers,result;
 await app({url,method,headers:{authorization},
  async *[Symbol.asyncIterator](){
   onRead?.();
   if(body!==undefined)yield Buffer.from(JSON.stringify(body));
  },
 },{writeHead(code,values){status=code;headers=new Headers(values);},end(data){result=JSON.parse(data);}});
 return {status,headers,body:result};
}

async function edge(env,path,method='GET',onRead) {
 const response=await light.fetch(new Request('https://staging.invalid'+path,{method}),{
  env,
  get kv(){onRead?.();throw Error('KV touched');},
  get sql(){onRead?.();throw Error('SQL touched');},
 });
 return {status:response.status,headers:response.headers,body:await response.json()};
}

test('Compute and deployed Function apply the same wire contract before any body, auth, SQL, KV or Drive work',async()=>{
 let touched=0;
 const onRead=()=>{touched++;};
 const deniedPort=new Proxy({}, {get(){onRead();throw Error('unexpected port access');}});
 for(const {env,body,retryAfter} of wire) {
  const app=handler({env,enabled:true,repository:deniedPort,verifyGoogleIdentity:onRead,checkSchema:onRead,
   packageGate:{},packageMedia:deniedPort,backup:deniedPort,admin:deniedPort,adminV1:deniedPort,
   courses:deniedPort,capsuleJobs:deniedPort,contentV2:deniedPort});
  for(const response of [
   ...await Promise.all(userRoutes.map(url=>compute(app,url,{onRead}))),
   ...await Promise.all(lightRoutes.map(url=>edge(env,url,'GET',onRead))),
  ]) {
   assert.equal(response.status,503);
   assert.deepEqual(response.body,body);
   assert.equal(response.headers.get('retry-after'),retryAfter);
   assert.equal(response.headers.get('cache-control'),'no-store');
   assert.ok(Buffer.byteLength(JSON.stringify(response.body))<300);
  }
  assert.equal((await compute(app,'/_staging/catalog/publish',{onRead})).status,404);
 }
 assert.equal(touched,0);
});

test('liveness and route/method errors retain priority, and absent optional features retain 404',async()=>{
 const env={P22_SERVICE_MODE:'MAINTENANCE'};
 const app=handler({env,enabled:true,repository:{}});
 for(const name of ['/_staging/unknown','/_staging/session/check/extra','/_staging/status']) {
  assert.equal((await compute(app,name)).status,404);
  assert.equal((await edge(env,name)).status,404);
 }
 assert.equal((await compute(app,'/_staging/transfer/open-upload')).status,404);
 assert.equal((await compute(app,'/_staging/session/google',{method:'GET'})).status,405);
 assert.equal((await edge(env,lightRoutes[0],'POST')).status,405);
 const health={status:'ok',environment:'staging'};
 assert.deepEqual((await compute(app,'/healthz',{method:'GET'})).body,health);
 assert.deepEqual((await edge(env,'/healthz')).body,health);
 assert.equal((await compute(app,'/healthz')).status,405);
 assert.equal((await edge(env,'/healthz','POST')).status,405);
});

test('maintenance preserves operator capability checks, expiry and explicit enablement',async()=>{
 const env={P22_SERVICE_MODE:'MAINTENANCE'};
 const cap=randomBytes(32).toString('base64url');
 const sha256=createHash('sha256').update(cap).digest('hex');
 let now=1000,calls=0;
 const repository={async migrate(){calls++;}};
 const app=handler({env,repository,enabled:true,applyMigration:migrationOperation({repository,sha256,until:1010,clock:()=>now})});
 const route='/_staging/ops/migrate';
 assert.equal((await compute(app,route,{method:'GET'})).status,405);
 assert.equal((await compute(app,route,{authorization:'Bearer invalid'})).status,401);
 assert.equal(calls,0);
 assert.equal((await compute(app,route,{authorization:'Bearer '+cap})).status,200);
 now=1010;
 assert.equal((await compute(app,route,{authorization:'Bearer '+cap})).status,403);
 assert.equal(calls,1);
 for(const url of ['ops/drive-probe','ops/drive-rotation-pin','drive-oauth/start'])
  assert.equal((await compute(app,'/_staging/'+url)).status,404);

 now=1000;
 let driveCalls=0;
 const ends=1100;
 const driveProbe=driveProbeControl({P22_ENVIRONMENT:'staging',P22_STAGE26_DATABASE_URL:'controlled',
  P22_DRIVE_PROBE_MODE:'private-only',P22_DRIVE_PROBE_UNTIL_MS:String(ends),P22_DRIVE_PROBE_AUTH_SHA256:sha256},
 {clock:()=>now,launch:()=>{driveCalls++;}});
 const rotationPin=driveRotationPin({until:ends,fingerprint:sha256},()=>{driveCalls++;},()=>now);
 const driveApp=handler({env,driveProbe,rotationPin});
 assert.equal((await compute(driveApp,driveProbePath,{authorization:'Bearer invalid'})).status,401);
 assert.equal((await compute(driveApp,driveRotationPinPath,{method:'GET',authorization:'Bearer invalid'})).status,401);
 now=ends;
 assert.equal((await compute(driveApp,driveProbePath,{authorization:'Bearer '+cap})).status,403);
 assert.equal((await compute(driveApp,driveRotationPinPath,{method:'GET',authorization:'Bearer '+cap})).status,410);
 assert.equal(driveCalls,0);
});

test('a started direct upload commit reaches its SQL checkpoint, new writes wait, and an exact retry reuses it',{timeout:15000},async t=>{
 const f=await fixture();t.after(f.close);
 await f.owner();
 await f.repo.migrate({packageMedia:true});
 const claims=f.claims(f.session);
 const env={P22_SERVICE_MODE:'NORMAL'};
 const bytes=Buffer.from('controlled U2-S media');
 const sha256=createHash('sha256').update(bytes).digest('hex');
 const file={contentId:'track',revisionId:'r1',sha256,byteLength:bytes.length,mime:'audio/wav'};
 const manifest={schemaVersion:1,files:[file]};
 const offer={operationId:'update-direct',direction:'upload',manifest,manifestHash:digest(manifest)};
 const ref={operationId:offer.operationId,manifestHash:offer.manifestHash,contentId:file.contentId,revisionId:file.revisionId};
 let allocations=0,opens=0,verifies=0,providerBytes;
 const entered=Promise.withResolvers(),release=Promise.withResolvers();
 const store={
  async allocateId(){allocations++;return 'isolated-object';},
  async begin(_file,fileId){opens++;return {fileId,privateSessionUrl:'https://private.invalid/fixture'};},
  offerDirectUpload(_location,_file,grant){return {...grant,url:'https://transfer.invalid/fixture'};},
  async verifyDirectUpload(location,descriptor){
   verifies++;
   entered.resolve();
   await release.promise;
   assert.equal(location.fileId,'isolated-object');
   assert.equal(descriptor.sha256,createHash('sha256').update(providerBytes).digest('hex'));
  },
 };
 const packageGate=new PackageAdmission(f.repo,{requireCommittedMedia:true});
 const packageMedia=new PackageMedia(packageGate,async()=>store,f.key);
 const app=handler({env,enabled:true,repository:f.repo,sessionKey:f.key,clock:f.clock,packageGate,packageMedia});
 const send=(route,body)=>compute(app,'/_staging/transfer/'+route,{body,authorization:'Bearer '+f.token()});
 await packageGate.admit(claims,offer);
 assert.match((await send('open-upload',ref)).body.directUpload.url,/transfer.invalid/);

 // A simulated provider accepts bytes under an already issued grant outside P22.
 const pending=send('commit-upload',ref);
 await Promise.race([entered.promise,pending.then(response=>assert.fail(JSON.stringify(response.body)))]);
 env.P22_SERVICE_MODE='DRAINING';
 providerBytes=bytes;
 try {
  const queries=f.queries.length;
  for(const route of ['open-upload','commit-upload','finish-package']) {
   assert.equal((await send(route,ref)).status,503);
  }
  assert.equal(f.queries.length,queries);
 } finally {
  release.resolve();
 }
 const committed=await pending;
 assert.equal(committed.status,200);
 assert.equal(committed.body.verified,true);
 env.P22_SERVICE_MODE='MAINTENANCE';
 assert.equal((await send('commit-upload',ref)).status,503);
 env.P22_SERVICE_MODE='NORMAL';
 const retry=await send('commit-upload',ref);
 assert.deepEqual(retry.body,{...committed.body,committed:true,offset:bytes.length});
 const finish={operationId:ref.operationId,manifestHash:ref.manifestHash};
 const receipt=await send('finish-package',finish);
 assert.equal(receipt.status,200);
 assert.equal(typeof receipt.body.receiptId,'string');
 assert.deepEqual((await send('finish-package',finish)).body,receipt.body);
 assert.deepEqual([allocations,opens,verifies],[1,1,1]);
});
