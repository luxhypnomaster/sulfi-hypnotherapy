import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import test from 'node:test';
import {sign} from '../core/security.mjs';
import {digest} from '../core/contracts.mjs';
import {handler} from '../compute.mjs';
import {PackageAdmission} from '../adapters/package_admission.mjs';
import {fixture} from './support.mjs';

const file={contentId:'synthetic-track',revisionId:'r1',sha256:'a'.repeat(64),byteLength:44,mime:'audio/wav'};
const ref=({contentId,revisionId,sha256})=>({contentId,revisionId,sha256});
const make=(operationId,direction,files=[file],snapshotId,root=ref(file))=>{
 const manifest={schemaVersion:1,files,...(direction==='download'?{root}:{})};
 return {operationId,direction,manifest,manifestHash:digest(manifest),...(snapshotId?{snapshotId}:{})};
};

test('SQL package admits immutable upload, supports idempotent cancel, isolates identity and revokes after generation change',async t=>{
 const f=await fixture();
 t.after(f.close);
 await f.repo.migrate({packageAdmission:true});
 const gate=new PackageAdmission(f.repo);
 const owner=f.claims(f.session);
 const command=make('send-1','upload',[file,{...file,contentId:'synthetic-same-bytes'}]);
 await assert.rejects(gate.admit(owner,command),{code:'PACKAGE_PUBLISH_DENIED'});
 await f.owner();
 const saved=await gate.admit(owner,command);
 assert.equal(saved.state,'admitted');
 assert.deepEqual([saved.files,saved.bytes],[2,44]);
 assert.deepEqual(await gate.admit(owner,command),saved);
 await assert.rejects(gate.admit(owner,make('send-1','upload',[{...file,byteLength:45}])),{code:'PACKAGE_IDEMPOTENCY_CONFLICT'});
 await assert.rejects(gate.admit(owner,make('conflict','upload',[file,{...file,contentId:'synthetic-other',byteLength:45}])),{code:'PACKAGE_HASH_DESCRIPTOR_CONFLICT'});
 const other=await f.repo.restore(f.proof('synthetic-other'),'other-install','login',{allowNew:true});
 await assert.rejects(gate.lookup(f.claims(other),{operationId:'send-1'}),{code:'PACKAGE_NOT_FOUND'});
 assert.equal((await gate.lookup(owner,{operationId:'send-1'},{cancel:true})).state,'cancelled');
 assert.equal((await gate.admit(owner,command)).state,'cancelled');
 await gate.admit(owner,make('send-later','upload'));
 await f.pool.query("INSERT INTO p22_stage26.installation_security (iid,blocked,generation) VALUES ($1,false,1)",[f.session.iid]);
 const refreshed=await f.repo.restore(f.proof(),f.session.iid,'fresh-generation',{allowNew:true});
 await assert.rejects(gate.lookup(f.claims(refreshed),{operationId:'send-later'}),{code:'PACKAGE_REVOKED'});
 const transient=make('expires','upload');
 await gate.admit(f.claims(refreshed),transient);
 f.advance(901);
 const restored=await f.repo.restore(f.proof(),f.session.iid,'after-package-expiry',{allowNew:true});
 assert.equal((await gate.admit(f.claims(restored),transient)).state,'expired');
 await assert.rejects(gate.authorizeFile(f.claims(restored),{
  operationId:transient.operationId,contentId:file.contentId,revisionId:file.revisionId,
  manifestHash:transient.manifestHash,
 }),{code:'PACKAGE_NOT_ACTIVE'});
});

test('HTTP exact download admission uses current verified SQL snapshot and status gate',async t=>{
 const f=await fixture();
 t.after(f.close);
 await f.repo.migrate({packageAdmission:true});
 await f.owner();
 const snap=f.snapshot();
 snap.items[0]={...snap.items[0],mime:file.mime,byteLength:file.byteLength};
 const owner=f.claims(f.session);
 const head=await f.repo.publish(owner,{requestId:'publish',snapshot:snap,expectedRevision:0});
 const reader=await f.repo.restore(f.proof('synthetic-reader'),'reader-install','reader-login',{allowNew:true});
 const token=sign(f.claims(reader),f.key);
 const gate=new PackageAdmission(f.repo);
 const server=createServer(handler({env:{P22_SERVICE_MODE:'NORMAL'},repository:f.repo,identityKey:f.identityKey,sessionKey:f.key,
  enabled:true,clock:f.clock,packageGate:gate}));
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 t.after(()=>{server.closeAllConnections();server.close();});
 const send=async (path,body,bearer=token)=>{
  const response=await fetch('http://127.0.0.1:'+server.address().port+'/_staging/transfer/'+path,{
   method:'POST',headers:{Authorization:'Bearer '+bearer},body:JSON.stringify(body),
  });
  return [response.status,await response.json()];
 };
 const command=make('read-1','download',[file],head.snapshotId);
 assert.equal((await send('admit',command,'wrong'))[0],401);
 assert.deepEqual(await send('admit',make('unknown','download',[{...file,contentId:'other'}],head.snapshotId)),
  [403,{error:'PACKAGE_FILE_NOT_PUBLISHED'}]);
 assert.deepEqual(await send('admit',make('forged','download',[{...file,byteLength:200}],head.snapshotId)),
  [403,{error:'PACKAGE_FILE_NOT_PUBLISHED'}]);
 const result=await send('admit',command);
 assert.equal(result[0],200);
 assert.equal(result[1].state,'admitted');
 assert.equal(result[1].manifestHash,command.manifestHash);
 assert.equal(Object.hasOwn(result[1],'url'),false);
 const request={operationId:command.operationId,contentId:file.contentId,revisionId:file.revisionId,
  manifestHash:command.manifestHash};
 const oldQueries=f.queries.length;
 const allowed=await send('file',request);
 const {files,bytes,...admission}=result[1];
 assert.equal(files,1);
 assert.equal(bytes,file.byteLength);
 assert.deepEqual(allowed,[200,{...admission,file}]);
 assert.equal(f.queries.slice(oldQueries).some(query=>query.includes('FROM p22_stage26.snapshots')),false);
 assert.deepEqual(await send('file',{...request,revisionId:'forged'}),[403,{error:'PACKAGE_FILE_NOT_ADMITTED'}]);

 const newer=f.snapshot(2,'Next edition');
 await f.repo.publish(owner,{requestId:'refresh',snapshot:newer,expectedRevision:1});
 assert.deepEqual(await send('status',{operationId:'read-1'}),[409,{error:'PACKAGE_SNAPSHOT_CHANGED'}]);
 assert.equal((await send('cancel',{operationId:'read-1'}))[1].state,'cancelled');
 assert.deepEqual(await send('file',request),[409,{error:'PACKAGE_NOT_ACTIVE'}]);
});

test('course admission resolves an exact transitive closure and rejects a subset or unrelated track',async t=>{
 const f=await fixture();
 t.after(f.close);
 await f.repo.migrate({packageAdmission:true});
 await f.owner();
 const other={...file,contentId:'synthetic-second'};
 const unrelated={...file,contentId:'synthetic-unrelated'};
 const program={contentId:'synthetic-program',revisionId:'p1',sha256:'b'.repeat(64),dependencies:[ref(file),ref(other)]};
 const course={contentId:'synthetic-course',revisionId:'c1',sha256:'c'.repeat(64),dependencies:[ref(program),ref(file)]};
 const snapshot=f.snapshot();
 snapshot.items=[course,program,...[file,other,unrelated].map(item=>({...item,dependencies:[]}))];
 const head=await f.repo.publish(f.claims(f.session),{requestId:'course',snapshot,expectedRevision:0});
 const gate=new PackageAdmission(f.repo);
 const read=(operation,files)=>gate.admit(f.claims(f.session),make(operation,'download',files,head.snapshotId,ref(course)));
 await assert.rejects(read('subset',[file]),{code:'PACKAGE_FILE_NOT_PUBLISHED'});
 await assert.rejects(read('overscope',[file,unrelated]),{code:'PACKAGE_FILE_NOT_PUBLISHED'});
 const result=await read('exact',[file,other]);
 assert.equal(result.files,2);
 assert.equal(result.bytes,44);
});
