import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Buffer} from 'node:buffer';
import test from 'node:test';
import {DriveBackupStorage} from '../adapters/backup_storage.mjs';
import {DriveBinaryStore,driveChunkBytes} from '../adapters/drive_binary.mjs';

function fixture(mime='audio/mpeg') {
 const blob = Buffer.alloc(driveChunkBytes+3,7);
 const descriptor = {mime,byteLength:blob.length,sha256:createHash('sha256').update(blob).digest('hex')};
 const privateMeta = {
  shared:false,trashed:false,permissions:[{id:'fixture-owner',role:'owner',type:'user'}],
 };
 const folder = {id:'fixture-folder',mimeType:'application/vnd.google-apps.folder',...privateMeta};
 const file = {id:'fixture-file',parents:[folder.id],mimeType:descriptor.mime,size:String(blob.length),
  sha256Checksum:descriptor.sha256,...privateMeta};
 const control = {offset:0,exists:false,reads:0,requests:0,loseCommit:false,corruptRange:false,quota:{limit:'2000000',usage:'70000'}};
 const adapter = new DriveBinaryStore({
  folderId:folder.id,ownerPermissionId:'fixture-owner',accessToken:async()=> 'test-provider-token-not-live',
  request:async (endpoint,opts) => {
   const url = new URL(endpoint);
   control.requests++;
   assert.equal(url.origin,'https://www.googleapis.com');
   assert.equal(opts.redirect,'manual');
   assert.equal(opts.headers.Authorization,'Bearer test-provider-token-not-live');
   if (url.pathname.endsWith('/about')) return Response.json({storageQuota:control.quota});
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
    return new Response(null,{headers:{Location:'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&session_crd=server-only-fixture&upload_id='+('s'.repeat(240))}});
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
 for (const parameter of ['session_crd=bad%20value','session_crd=first&session_crd=second','unrelated=resumable']) {
  const privateSessionUrl='https://www.googleapis.com/upload/drive/v3/files?upload_id=fixture&'+parameter;
  await assert.rejects(adapter.upload({fileId:file.id,privateSessionUrl},descriptor),{code:'DRIVE_SESSION_SCOPE'});
 }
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

test('public offer requires an exact immutable object and explicit link ACL', async () => {
 const {adapter,descriptor,folder,file,control} = fixture();
 control.exists = true;
 const request = {assetRevisionId:'revision-fixture',expiresAtMs:Date.now()+60_000};
 await assert.rejects(adapter.offerPublicDownload(file.id,descriptor,request),{code:'DRIVE_PRIVATE_SCOPE'});
 file.shared = true;
 file.permissions = [...file.permissions,{type:'anyone',role:'reader',allowFileDiscovery:false}];
 const offer = await adapter.offerPublicDownload(file.id,descriptor,request);
 assert.equal(offer.url,'https://drive.google.com/uc?export=download&id=fixture-file');
 assert.equal(offer.sha256,descriptor.sha256);
 assert.equal(offer.assetRevisionId,request.assetRevisionId);
 assert.equal(offer.expiresAtMs,request.expiresAtMs);
 assert.equal(control.reads,0);
 await assert.rejects(adapter.offerPublicDownload(file.id,descriptor,{...request,expiresAtMs:1}),
  {code:'DRIVE_GRANT_INVALID'});
 await assert.rejects(adapter.readRange(file.id,descriptor,0,3),{code:'DRIVE_PRIVATE_SCOPE'});
 file.parents = ['foreign'];
 await assert.rejects(adapter.offerPublicDownload(file.id,descriptor,request),{code:'DRIVE_METADATA_MISMATCH'});
 assert.equal(folder.shared,false);
});

test('direct upload offer exposes only one session and independent readback validates the object', async () => {
 const {adapter,descriptor,file,control} = fixture();
 const location = await adapter.begin(descriptor, await adapter.allocateId());
 const offer = adapter.offerDirectUpload(location,descriptor,{
  sessionId:'operation-upload',expiresAtMs:Date.now()+60_000,
 });
 assert.deepEqual(Object.keys(offer).sort(),
  ['byteLength','expiresAtMs','kind','sessionId','sha256','url'].sort());
 assert.equal(new URL(location.privateSessionUrl).searchParams.get('session_crd'),'server-only-fixture');
 assert.equal(new URL(offer.url).searchParams.has('session_crd'),false);
 assert.equal(new URL(offer.url).searchParams.get('upload_id'),new URL(location.privateSessionUrl).searchParams.get('upload_id'));
 await assert.rejects(adapter.verifyDirectUpload(location,descriptor),{code:'DRIVE_FILE_NOT_FOUND'});
 control.exists = true;
 assert.deepEqual(await adapter.verifyDirectUpload(location,descriptor),{
  byteLength:descriptor.byteLength,sha256:descriptor.sha256,
 });
 file.sha256Checksum = 'b'.repeat(64);
 await assert.rejects(adapter.verifyDirectUpload(location,descriptor),{code:'DRIVE_CHECKSUM_MISMATCH'});
 assert.equal(control.reads,0);
});

test('Drive server refresh uses only a single-file scope and checks scope again on renewal', async () => {
 const {createDriveAccessToken} = await import('../adapters/drive_oauth.mjs');
 const scope = 'https://www.googleapis.com/auth/drive.file';
 let token = 'fixture-access-one', scopes = [scope], tokenChecks = 0, grants = 0;
 const acquire = createDriveAccessToken({
  clientId:'fixture-client',clientSecret:'fixture-secret',refreshToken:'fixture-refresh',
 },{
  createClient:() => ({
   setCredentials(value) { assert.deepEqual(value,{refresh_token:'fixture-refresh'}); },
   async getAccessToken() { grants++; return {token}; },
   async getTokenInfo(value) { assert.equal(value,token); tokenChecks++; return {scopes}; },
  }),
 });
 assert.deepEqual(await Promise.all([acquire(),acquire()]),[token,token]);
 assert.equal(grants,1);
 assert.equal(await acquire(),token);
 assert.equal(tokenChecks,1);
 token = 'fixture-access-two';
 scopes = [scope,'https://www.googleapis.com/auth/drive'];
 await assert.rejects(acquire(),{code:'DRIVE_SCOPE_MISMATCH'});
 assert.equal(tokenChecks,2);
});


test('backup uses private opaque Drive files and reconciles an interrupted commit under the reserved ID',async()=>{
 const {adapter,descriptor,blob,control,folder}=fixture('application/octet-stream');
 const destination=new DriveBackupStorage(adapter);
 assert.equal(await destination.capacity(),1930000n);
 const reserved=await destination.reserve();
 control.loseCommit=true;
 const receipt=await destination.put(blob,{sha256:descriptor.sha256,bytes:blob.length,objectId:reserved});
 assert.equal(receipt.id,reserved);
 assert.deepEqual(await destination.read(receipt),blob);
 const requestCount=control.requests;
 assert.equal((await destination.put(blob,{sha256:descriptor.sha256,bytes:blob.length,objectId:reserved})).id,reserved);
 // Only revalidation requests are needed. No new upload session or Drive ID.
 assert.equal(control.requests-requestCount,2);
 folder.shared=true;
 await assert.rejects(destination.capacity(),{code:'DRIVE_PRIVATE_SCOPE'});
});

test('Drive quota independently verifies the private folder and preserves exact byte counts', async () => {
 const {adapter,control,folder}=fixture();
 control.quota={usage:'9007199254740993000',limit:'9100000000000000000'};
 assert.deepEqual(await adapter.storageQuota(),{usedBytes:control.quota.usage,limitBytes:control.quota.limit});
 assert.equal(control.requests,2);
 control.quota={usage:'9007199254740993000'};
 assert.deepEqual(await adapter.storageQuota(),{usedBytes:control.quota.usage,limitBytes:null});
 assert.equal(await adapter.backupFreeBytes(),null);
 control.quota={usage:160,limit:'200'};
 await assert.rejects(adapter.storageQuota(),{code:'DRIVE_QUOTA_UNAVAILABLE'});
 folder.shared=true;
 await assert.rejects(adapter.storageQuota(),{code:'DRIVE_PRIVATE_SCOPE'});
});
