import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {handler} from '../../compute.mjs';
import {PackageAdmission} from '../../adapters/package_admission.mjs';
import {PackageMedia} from '../../adapters/package_media.mjs';
import {PostgresRepository} from '../../adapters/postgres.mjs';
import {fail} from '../../core/security.mjs';
import {fixture} from '../support.mjs';

if (process.env.P22_TEST_FLUTTER!=='loopback-only') process.exit(2);
const sample=await fixture();
const audience='fixture-p22-app';
const owners=new Map([['fixture-master','fixture-master-sub'],['fixture-client','fixture-client-sub']]);
const repository=new PostgresRepository(sample.pool,{clock:sample.clock,googleAudience:audience,ownerSubjects:['fixture-master-sub']});
await repository.migrate({packageMedia:true});
const gate=new PackageAdmission(repository,{requireCommittedMedia:true});
const remote=new Map();
let next=0;
const provider={
 async allocateId(){return 'fixture-object-'+(++next);},
 async begin(_file,fileId){return {fileId,privateSessionUrl:'https://private.example/?session_crd=fixture-only'};},
 offerDirectUpload(_location,file,offer){return {...offer,sha256:file.sha256,byteLength:file.byteLength,url:'https://provider.example/'};},
 async upload(location,_file,offset,bytes){
  const last=remote.get(location.fileId) ?? Buffer.alloc(0);
  if (offset==null) return {offset:last.length};
  if (last.length!==offset) fail('PROVIDER_OFFSET',409);
  remote.set(location.fileId,Buffer.concat([last,bytes]));
  return {offset:last.length+bytes.length};
 },
 async verifyDirectUpload(location,file){
  const bytes=remote.get(location.fileId);
  if (!bytes || bytes.length!==file.byteLength || createHash('sha256').update(bytes).digest('hex')!==file.sha256) {
   fail('PROVIDER_HASH_MISMATCH',422);
  }
 },
 async readRange(fileId,_file,offset,length){return remote.get(fileId)?.subarray(offset,offset+length);},
};
const media=new PackageMedia(gate,async()=>provider,sample.key);
const server=createServer(handler({env:{P22_SERVICE_MODE:'NORMAL'},
 repository,enabled:true,clock:sample.clock,sessionKey:sample.key,packageGate:gate,packageMedia:media,
 verifyGoogleIdentity:async token=>{
  const sub=owners.get(token);
  if (!sub) fail('AUTH_REQUIRED',401);
  return {iss:'https://accounts.google.com',aud:audience,kind:'google-identity',sub,exp:sample.clock()+240};
 },
}));
server.listen(0,'127.0.0.1');
await once(server,'listening');
process.stdin.resume();
process.stdin.once('end',async()=>{
 server.closeAllConnections();
 await new Promise(resolve=>server.close(resolve));
 await sample.close();
});
console.log(JSON.stringify({port:server.address().port,now:sample.clock()*1000}));
