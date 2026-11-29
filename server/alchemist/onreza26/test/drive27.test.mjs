import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Buffer} from 'node:buffer';
import test from 'node:test';
import {DriveBinaryStore,driveChunkBytes} from '../adapters/drive_binary.mjs';

function fixture() {
 const blob = Buffer.alloc(driveChunkBytes+3,7);
 const descriptor = {mime:'audio/mpeg',byteLength:blob.length,sha256:createHash('sha256').update(blob).digest('hex')};
 const privateMeta = {
  shared:false,trashed:false,permissions:[{id:'fixture-owner',role:'owner',type:'user'}],
 };
 const folder = {id:'fixture-folder',mimeType:'application/vnd.google-apps.folder',...privateMeta};
 const file = {id:'fixture-file',parents:[folder.id],mimeType:descriptor.mime,size:String(blob.length),
  sha256Checksum:descriptor.sha256,...privateMeta};
 const control = {offset:0,exists:false,reads:0,requests:0,loseCommit:false,corruptRange:false};
 const adapter = new DriveBinaryStore({
  folderId:folder.id,ownerPermissionId:'fixture-owner',accessToken:async()=> 'test-provider-token-not-live',
  request:async (endpoint,opts) => {
   const url = new URL(endpoint);
   control.requests++;
   assert.equal(url.origin,'https://www.googleapis.com');
   assert.equal(opts.redirect,'manual');
   assert.equal(opts.headers.Authorization,'Bearer test-provider-token-not-live');
   if (url.pathname.endsWith('/generateIds')) return Response.json({ids:[file.id]});
   if (url.pathname.endsWith('/'+folder.id)) return Response.json(folder);
   if (url.pathname.endsWith('/'+file.id)) {
    if (!control.exists) return new Response(null,{status:404});
    if (url.searchParams.get('alt')!=='media') return Response.json(file);
    control.reads++;
    const [,a,b] = opts.headers.Range.match(/^bytes=(\d+)-(\d+)$/);
    return new Response(blob.subarray(Number(a),Number(b)+1),{
     status:206,headers:{'Content-Range':'bytes '+a+'-'+b+'/'+(blob.length + (control.corruptRange ? 1 : 0))},
    });
   }
   assert.equal(url.pathname,'/upload/drive/v3/files');
   if (opts.method==='POST') {
    assert.deepEqual(JSON.parse(opts.body).parents,[folder.id]);
    return new Response(null,{headers:{Location:'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=fixture-upload'}});
   }
   assert.equal(opts.method,'PUT');
   if (control.exists && control.loseCommit) return new Response(null,{status:410});
   const range = opts.headers['Content-Range'];
   if (!range.startsWith('bytes */')) {
    const [,a,b] = range.match(/^bytes (\d+)-(\d+)\/\d+$/);
    assert.equal(Number(a),control.offset);
    assert.deepEqual(opts.body,blob.subarray(Number(a),Number(b)+1));
    control.offset=Number(b)+1;
   }
   if (control.offset===blob.length) {
    control.exists=true;
    if (control.loseCommit) throw Error('controlled lost response');
    return Response.json({id:file.id},{status:201});
   }
   return new Response(null,{
    status:308,headers:control.offset ? {Range:'bytes=0-'+(control.offset-1)} : {},
   });
  },
 });
 return {adapter,descriptor,folder,file,blob,control};
}

test('private Drive gateway resumes committed ranges and reconciles a lost receipt without new objects', async () => {
 const {adapter,descriptor,blob,control} = fixture();
 const location = await adapter.begin(descriptor, await adapter.allocateId());
 assert.deepEqual(await adapter.upload(location,descriptor),{offset:0,committed:false});
 assert.deepEqual(await adapter.upload(location,descriptor,0,blob.subarray(0,driveChunkBytes)),
  {offset:driveChunkBytes,committed:false});
 assert.deepEqual(await adapter.upload(location,descriptor),{offset:driveChunkBytes,committed:false});
 control.loseCommit=true;
 await assert.rejects(adapter.upload(location,descriptor,driveChunkBytes,blob.subarray(driveChunkBytes)),
  {code:'DRIVE_NETWORK'});
 assert.deepEqual(await adapter.upload(location,descriptor),{offset:blob.length,committed:true});
 const chunks = await Promise.all([
  adapter.readRange(location.fileId,descriptor,0,driveChunkBytes),
  adapter.readRange(location.fileId,descriptor,driveChunkBytes,3),
 ]);
 assert.equal(createHash('sha256').update(Buffer.concat(chunks)).digest('hex'),descriptor.sha256);
 assert.equal(control.reads,2);
});

test('untrusted locations, changed ACL, foreign parent and mismatched checksum cannot fetch bytes', async () => {
 const {adapter,descriptor,folder,file,control} = fixture();
 await assert.rejects(adapter.upload({fileId:file.id,privateSessionUrl:'https://invalid.example/upload'},descriptor),
  {code:'DRIVE_SESSION_SCOPE'});
 assert.equal(control.requests,0);
 folder.shared=true;
 await assert.rejects(adapter.allocateId(),{code:'DRIVE_PRIVATE_SCOPE'});
 folder.shared=false;
 control.exists=true;
 file.parents=['another-folder'];
 await assert.rejects(adapter.readRange(file.id,descriptor,0,3),{code:'DRIVE_METADATA_MISMATCH'});
 file.parents=[folder.id];
 file.sha256Checksum='a'.repeat(64);
 await assert.rejects(adapter.readRange(file.id,descriptor,0,3),{code:'DRIVE_CHECKSUM_MISMATCH'});
 assert.equal(control.reads,0);
});


test('malformed ranges and private credential failures are rejected without leaking details', async () => {
 const {adapter,descriptor,file,control} = fixture();
 control.exists = true;
 control.corruptRange = true;
 await assert.rejects(adapter.readRange(file.id,descriptor,0,3), {code:'DRIVE_RANGE_MISMATCH'});
 adapter.accessToken = async () => { throw new Error('private provider failure'); };
 await assert.rejects(adapter.allocateId(), {message:'DRIVE_AUTH_REQUIRED'});
});
