import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {PostgresRepository} from '../../adapters/postgres.mjs';
import {PackageAdmission} from '../../adapters/package_admission.mjs';
import {ContentV2} from '../../adapters/content_v2.mjs';
import {PackageMedia} from '../../adapters/package_media.mjs';
import {digest} from '../../core/contracts.mjs';
import {unpack} from '../fixtures/synthetic_zip.mjs';
import {hash,driveFixture} from '../fixtures/drive_capsule_v2.mjs';

// Explicit single-use local cluster. A Unix socket with private permissions is required.
const host=process.env.P22_C5_TEST_SOCKET;
assert.match(host??'',/^\/(?:dev\/shm|tmp)\/[a-zA-Z0-9_/-]+$/);
const dbName='p22_c5_'+randomUUID().replaceAll('-','');
const config={host,user:process.env.USER??'agent',max:3};
const admin=new pg.Pool({...config,database:'postgres'});
let pool;
try {
 const {rows:[server]}=await admin.query(`SELECT current_setting('listen_addresses') AS address,
  current_setting('server_version') AS version, inet_server_addr() AS tcp`);
 assert.equal(server.address,'');assert.equal(server.tcp,null);
 await admin.query('CREATE DATABASE '+dbName);
 pool=new pg.Pool({...config,database:dbName});
 const repo=new PostgresRepository(pool,{syntheticOwner:'synthetic-c5-native'});
 await repo.migrate({capsulesV2:true});
 const identity={iss:'urn:alchemist:synthetic-idp',aud:'staging26-bootstrap',sub:'synthetic-c5-native',kind:'identity',
  iat:repo.clock(),exp:repo.clock()+280};
 const sessions=await Promise.all(['one','two'].map(iid=>repo.restore(identity,iid,'login',{allowNew:true}).catch(async error=>{
  assert.ok(['23505','40001'].includes(error.code));
  return repo.restore(identity,iid,'login-retry',{allowNew:true});
 })));
 const claims=s=>({sub:s.uid,sid:s.sid,iid:s.iid,rv:s.roleVersion});
 const drive=driveFixture(repo.clock),store=async()=>drive.store;
 const gate=new PackageAdmission(repo,{requireCommittedMedia:true});
 const v2=new ContentV2(repo,gate,store);gate.v2=v2;
 const transport=new PackageMedia(gate,store,Buffer.alloc(32,42));
 const entry=(await unpack(await readFile(new URL('../fixtures/capsule-c4/a.zip',import.meta.url))))
  .find(x=>x.name==='manifest.json');
 const manifest=JSON.parse(entry.data);
 const mp3=await readFile(new URL('../fixtures/capsule-c5/shared.mp3',import.meta.url));
 const sha256=hash(mp3),file={sha256,byteLength:mp3.length,mime:'audio/mpeg'};
 const track=manifest.records.audio_assets[0];
 Object.assign(track,{contentHash:sha256,filePath:'capsule://'+sha256,fileSizeBytes:mp3.length,format:'mp3'});
 manifest.files=[{path:'blobs/'+sha256,sha256,bytes:mp3.length}];
 delete manifest.id;manifest.id=digest(manifest);
 const scope='client:public';
 const input=i=>({scope,requestId:'upload-'+i,contentId:'track-'+i,snapshotId:null,meta:{title:'Synthetic MP3',manifest,files:[file]}});
 const results=await Promise.allSettled(sessions.map((s,i)=>v2.handle(claims(s),'upload-plan',input(i))));
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
 const won=results.findIndex(r=>r.status==='fulfilled'),lost=1-won;
 assert.ok(['V2_CONCURRENT_WRITE','V2_BLOB_LEASE_HELD'].includes(results[lost].reason.code));
 const plan=results[won].value,c=claims(sessions[won]);
 await assert.rejects(v2.handle(claims(sessions[lost]),'upload-plan',input(lost)),{code:'V2_BLOB_LEASE_HELD'});
 const {operationId,manifestHash}=plan.transfer,{contentId,revisionId}=plan.transfer.manifest.files[0];
 const ref={operationId,manifestHash,contentId,revisionId};
 await transport.handle(c,'open-upload',ref);
 await transport.handle(c,'upload-chunk',{...ref,offset:0,bytes:mp3.toString('base64')});
 await transport.handle(c,'commit-upload',ref);
 await transport.handle(c,'finish-package',{operationId,manifestHash});
 const reused=await v2.handle(claims(sessions[lost]),'upload-plan',input(lost));
 assert.equal(reused.transfer,null);
 assert.deepEqual(reused.reused,[file]);
 assert.equal(drive.counts.allocations,1);
 assert.deepEqual(drive.counts.writes,[{hash:sha256,bytes:mp3.length,mime:'audio/mpeg'}]);
 console.log(JSON.stringify({postgres:server.version,nativeConnections:2,status:'PASS',winner:won,
  fenced:results[lost].reason.code,providerWrites:drive.counts.writes}));
} finally {
 await pool?.end();
 await admin.end();
}
