import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {driveChunkBytes} from '../adapters/drive_binary.mjs';
import {verifyPrivateBytes,cleanupSyntheticFile,withSyntheticCleanup} from '../research/drive27_checks.mjs';

function fixture() {
 const bytes=Buffer.alloc(driveChunkBytes*2+32,7);
 const descriptor={mime:'audio/wav',byteLength:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
 const fileId='probe-new',folderId='probe-folder',ownerPermissionId='probe-owner';
 const row={id:fileId,name:'asset-'+fileId,parents:[folderId],trashed:false,mimeType:descriptor.mime,
  permissions:[{id:ownerPermissionId,type:'user',role:'owner'}]};
 const state={exists:true,deleted:0,lost:false,refuse:false,reads:[],events:[]};
 const options={fileId,folderId,ownerPermissionId,descriptor,record:(step,fields)=>state.events.push({step,...fields}),
  auth:async(path,opts={})=>{
   assert.equal(path.split('?')[0],fileId);
   if(opts.method==='DELETE'){
    state.deleted++;
    if(state.refuse)return new Response(null,{status:403});
    state.exists=false;
    if(state.lost)throw Error('response lost');
    return new Response(null,{status:204});
   }
   return state.exists?Response.json(row):new Response(null,{status:404});
  }};
 const adapter={readRange:async(id,d,offset,length)=>{
  assert.equal(id,fileId);assert.deepEqual(d,descriptor);
  state.reads.push([offset,length]);return bytes.subarray(offset,offset+length);
 }};
 return {bytes,descriptor,options,adapter,row,state};
}

test('probe hashes every private range and rejects incorrect bytes or length',async()=>{
 const {options,descriptor,adapter,state}=fixture();
 assert.deepEqual(await verifyPrivateBytes(adapter,options.fileId,descriptor),{bytes:descriptor.byteLength,sha256:descriptor.sha256});
 assert.deepEqual(state.reads,[[0,driveChunkBytes],[driveChunkBytes,driveChunkBytes],[2*driveChunkBytes,32]]);
 await assert.rejects(verifyPrivateBytes({readRange:async(id,d,o,n)=>Buffer.alloc(n)},options.fileId,descriptor),{code:'PRIVATE_BYTE_SHA_MISMATCH'});
 await assert.rejects(verifyPrivateBytes({readRange:async()=>Buffer.alloc(1)},options.fileId,descriptor),{code:'PRIVATE_BYTE_LENGTH_MISMATCH'});
});

test('probe cleans only its own allocated object even after failed transfer or lost delete reply',async()=>{
 const {options,state}=fixture();
 state.lost=true;
 await assert.rejects(withSyntheticCleanup(options,async()=>{throw Object.assign(Error('failed transfer'),{code:'DRIVE_NETWORK'})}),{code:'DRIVE_NETWORK'});
 assert.equal(state.deleted,1);
 assert.equal(state.exists,false);
 assert.deepEqual(state.events,[{step:'synthetic-cleanup',checked:true,state:'deleted'}]);
 assert.deepEqual(await cleanupSyntheticFile(options),{state:'absent'});
 assert.equal(state.deleted,1);
});

test('probe cleanup refuses foreign identity, owner or parent; reports unconfirmed deletion',async()=>{
 for(const patch of [{id:'foreign'},{name:'other'},{parents:['foreign']},{permissions:[]}]) {
  const {options,row,state}=fixture();Object.assign(row,patch);
  await assert.rejects(cleanupSyntheticFile(options),{code:'SYNTHETIC_CLEANUP_SCOPE'});
  assert.equal(state.deleted,0);
 }
 const {options,state}=fixture();state.refuse=true;
 await assert.rejects(withSyntheticCleanup(options,async()=>{throw Object.assign(Error('transfer'),{code:'DRIVE_NETWORK'})}),{code:'SYNTHETIC_CLEANUP_UNCONFIRMED'});
 assert.equal(state.exists,true);
 assert.deepEqual(state.events.map(e=>e.code),['DRIVE_NETWORK','SYNTHETIC_CLEANUP_UNCONFIRMED']);
 assert.equal(state.events[1].syntheticFileId,options.fileId);
});
