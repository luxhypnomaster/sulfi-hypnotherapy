import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {DriveBinaryStore,driveChunkBytes} from '../adapters/drive_binary.mjs';
import {createDriveAccessToken} from '../adapters/drive_oauth.mjs';
import {driveOAuthVault,vaultDriveCredential} from '../adapters/drive_oauth_vault.mjs';
import {secret} from '../core/security.mjs';
import {verifyPrivateBytes,withSyntheticCleanup} from './drive27_checks.mjs';

const origin = 'https://www.googleapis.com';
const hash = data => createHash('sha256').update(data).digest('hex');
const scopeError = code => Object.assign(new Error(code),{code});
const env = process.env;
let vaultPool;
const record = (step, fields) => console.log(JSON.stringify({step,...fields}));

async function probe() {
 if (env.P22_DRIVE_PROBE !== 'synthetic-permanent-storage') {
  throw scopeError('PROBE_DISABLED');
 }
 const folder = env.P22_DRIVE_PROBE_FOLDER_ID;
 const technical = env.P22_DRIVE_PROBE_TECHNICAL_ID;
 const credentials = {clientId:env.P22_DRIVE_CLIENT_ID,clientSecret:env.P22_DRIVE_CLIENT_SECRET};
 let accessToken, ownerPermissionId;
 if (env.P22_DRIVE_CREDENTIAL_SOURCE==='vault') {
  if (env.P22_ENVIRONMENT!=='staging' || !env.P22_STAGE26_DATABASE_URL ||
      env.P22_DRIVE_REFRESH_TOKEN) throw scopeError('DRIVE_VAULT_STAGING_REQUIRED');
  const {Pool}=await import('pg');
  vaultPool=new Pool({connectionString:env.P22_STAGE26_DATABASE_URL,max:1,connectionTimeoutMillis:5000});
  const vault=driveOAuthVault({pool:vaultPool,key:secret(env.P22_DRIVE_VAULT_KEY),
   clientId:credentials.clientId,folderId:folder});
  ({accessToken,ownerPermissionId}=await vaultDriveCredential(vault,credentials));
 } else {
  ownerPermissionId=env.P22_DRIVE_PROBE_OWNER_PERMISSION_ID;
  accessToken=createDriveAccessToken({...credentials,refreshToken:env.P22_DRIVE_REFRESH_TOKEN});
 }
 const adapter = new DriveBinaryStore({folderId:folder,ownerPermissionId,accessToken});
 await adapter.checkFolder();
 const authRequest = async (path, options = {}) => fetch(origin + '/drive/v3/' + path,{
  ...options,redirect:'manual',signal:AbortSignal.timeout(20000),
  headers:{...options.headers,Authorization:'Bearer ' + await accessToken()},
 });
 const auth = (path, options) => authRequest('files/'+path,options);
 const idPart = id => {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,180}$/.test(id)) throw scopeError('TARGET_ID_INVALID');
  return encodeURIComponent(id);
 };
 // The operator verifies the root → technical → temp chain separately.
 // The minimal Drive grant only needs access to the selected temp folder.
 const target = await auth(idPart(folder)+'?fields=id,name,parents,shared,trashed');
 if (target.status !== 200) throw scopeError('TARGET_METADATA_UNAVAILABLE');
 const row = await target.json();
 if (row.id !== folder || row.name !== 'temp' || row.shared !== false ||
     row.trashed !== false || row.parents?.length !== 1 || row.parents[0] !== idPart(technical)) {
  throw scopeError('TARGET_SCOPE_MISMATCH');
 }
 record('target',{verified:true});

 const bytes = Buffer.alloc(driveChunkBytes * 2 + 32);
 bytes.write('RIFF',0);
 bytes.writeUInt32LE(bytes.length-8,4);
 bytes.write('WAVEfmt ',8);
 bytes.writeUInt32LE(16,16);
 bytes.writeUInt16LE(1,20);
 bytes.writeUInt16LE(1,22);
 bytes.writeUInt32LE(16000,24);
 bytes.writeUInt32LE(32000,28);
 bytes.writeUInt16LE(2,32);
 bytes.writeUInt16LE(16,34);
 bytes.write('data',36);
 bytes.writeUInt32LE(bytes.length-44,40);
 const descriptor = {mime:'audio/wav',sha256:hash(bytes),byteLength:bytes.length};
 const fileId = await adapter.allocateId();
 // The ID comes only from this run's generateIds call; never from an operator input.
 await withSyntheticCleanup({auth,fileId,folderId:folder,ownerPermissionId,descriptor,record},async()=>{
 const locator = await adapter.begin(descriptor,fileId);
 const offer = adapter.offerDirectUpload(locator,descriptor,{
  sessionId:'drive27-synthetic-probe',expiresAtMs:Date.now()+10*60_000,
 });
 const ranges = [0,driveChunkBytes,driveChunkBytes*2];
 const directPut = (contentRange, body) => fetch(offer.url,{
  method:'PUT',redirect:'manual',signal:AbortSignal.timeout(20000),body,
  headers:{'Content-Range':contentRange,'Content-Type':descriptor.mime},
 });
 let providerOffset = 0;
 let directUpload = false;
 const status = await directPut('bytes */'+bytes.length,Buffer.alloc(0));
 record('direct-upload-status',{http:status.status,redirect:status.headers.has('location')});
 if (status.status === 308 && !status.headers.has('location') && !status.headers.has('range')) {
  for (const offset of ranges) {
   const body = bytes.subarray(offset,offset+driveChunkBytes);
   const end = offset+body.length-1;
   const response = await directPut('bytes '+offset+'-'+end+'/'+bytes.length,body);
   record('direct-upload-range',{offset,length:body.length,http:response.status});
   if (end+1 === bytes.length) {
    if (![200,201].includes(response.status)) throw scopeError('DIRECT_UPLOAD_UNCONFIRMED');
    await adapter.verifyDirectUpload(locator,descriptor);
    directUpload = true;
   } else {
    if (response.status !== 308 || response.headers.get('range') !== 'bytes=0-'+end) {
     throw scopeError('DIRECT_UPLOAD_OFFSET_MISMATCH');
    }
    const resumed = await directPut('bytes */'+bytes.length,Buffer.alloc(0));
    if (resumed.status !== 308 || resumed.headers.get('range') !== 'bytes=0-'+end) {
     throw scopeError('DIRECT_UPLOAD_RESUME_MISMATCH');
    }
   }
  }
 } else if ([400,401,403,404].includes(status.status) && !status.headers.has('location')) {
  // Separate provider capability evidence; the status-only request sent no bytes.
  providerOffset = (await adapter.upload(locator,descriptor)).offset;
  if (providerOffset !== 0) throw scopeError('UNEXPECTED_PROVIDER_OFFSET');
  for (const offset of ranges) {
   const ack = await adapter.upload(locator,descriptor,offset,bytes.subarray(offset,offset+driveChunkBytes));
   providerOffset = ack.offset;
  }
  if (providerOffset !== bytes.length) throw scopeError('FALLBACK_UPLOAD_UNCONFIRMED');
  await adapter.verifyDirectUpload(locator,descriptor);
 } else {
  throw scopeError('DIRECT_UPLOAD_UNCONFIRMED');
 }
 record('independent-receipt',{checked:true,directUpload,bytes:bytes.length,sha256:descriptor.sha256});
 const privateReceipt=await verifyPrivateBytes(adapter,fileId,descriptor);
 record('private-byte-receipt',{checked:true,...privateReceipt});

 if (env.P22_DRIVE_PROBE_PRIVATE_URI === 'synthetic-only') {
  try {
   const initial = await auth(idPart(fileId)+'/download',{method:'POST'});
   record('private-uri-issue',{http:initial.status});
   if (initial.status !== 200) throw scopeError('PRIVATE_URI_ISSUE_FAILED');
   let operation = await initial.json();
   for (let attempt=0; attempt<3 && operation.done !== true; attempt++) {
    const name = operation.name;
    if (typeof name !== 'string' || !/^operations\/[A-Za-z0-9_-]{1,240}$/.test(name)) {
     throw scopeError('PRIVATE_URI_OPERATION_INVALID');
    }
    await delay(1500);
    const response = await authRequest(name);
    if (response.status !== 200) throw scopeError('PRIVATE_URI_POLL_FAILED');
    operation = await response.json();
   }
   if (operation.done !== true || !operation.response?.downloadUri) {
    throw scopeError('PRIVATE_URI_NOT_READY');
   }
   const uri = new URL(operation.response.downloadUri);
   const allowed = ['https://drive.google.com','https://drive.usercontent.google.com',origin];
   if (!allowed.includes(uri.origin) || uri.username || uri.password || uri.hash) {
    throw scopeError('PRIVATE_URI_ORIGIN_UNCONFIRMED');
   }
   // Report provider behavior without echoing the potentially bearer URI.
   const response = await fetch(uri,{
    redirect:'manual',signal:AbortSignal.timeout(20000),headers:{Range:'bytes=0-31'},
   });
   let byteMatch = false;
   if (response.status === 206 &&
       response.headers.get('content-range') === 'bytes 0-31/'+bytes.length) {
    const sample = [];
    for await (const part of response.body ?? []) {
     sample.push(...part.subarray(0,33));
     if (sample.length > 32) break;
    }
    byteMatch = Buffer.from(sample).equals(bytes.subarray(0,32));
   }
   record('private-uri-anonymous-range',{http:response.status,byteMatch,
    partialAllowed:operation.response.partialDownloadAllowed === true,
    redirect:response.headers.has('location'),expiryVerified:false});
   await adapter.verifyDirectUpload(locator,descriptor);
  } catch (error) {
   record('private-uri-unverified',{code:/^PRIVATE_URI_[A-Z_]+$/.test(error?.code ?? '')
    ? error.code : 'PRIVATE_URI_UNAVAILABLE'});
  }
 }

 if (env.P22_DRIVE_PROBE_LINK !== 'allow-synthetic-only') return;
 const permissionsPath = idPart(fileId)+'/permissions';
 await adapter.verifyDirectUpload(locator,descriptor);
 // Unique fileId allocated in this run; no input can name a file to share.
 // Drive uses the same ID for the single anonymous principal on a file.
 let permissionId = 'anyoneWithLink';
 try {
  const result = await auth(permissionsPath+'?fields=id,type,role,allowFileDiscovery',{
   method:'POST',headers:{'Content-Type':'application/json'},
   body:JSON.stringify({type:'anyone',role:'reader',allowFileDiscovery:false}),
  });
  if (![200,201].includes(result.status)) throw scopeError('PUBLIC_PROBE_PERMISSION_FAILED');
  const permission = await result.json();
  permissionId = typeof permission.id === 'string' ? idPart(permission.id) : permissionId;
  const download = await adapter.offerPublicDownload(fileId,descriptor,{
   assetRevisionId:'synthetic-drive27',expiresAtMs:Date.now()+60_000,
  });
  const pieces = [];
  for (const offset of ranges) {
   const last = Math.min(offset+driveChunkBytes,bytes.length)-1;
   let url = new URL(download.url);
   for (let hop=0; hop<4; hop++) {
    const response = await fetch(url,{
     redirect:'manual',signal:AbortSignal.timeout(20000),headers:{Range:'bytes='+offset+'-'+last},
    });
    if ([301,302,303,307,308].includes(response.status)) {
     const next = new URL(response.headers.get('location') ?? '',url);
     if (next.origin !== 'https://drive.usercontent.google.com' ||
         next.pathname !== '/download' || next.searchParams.getAll('id').length !== 1 ||
         next.searchParams.get('id') !== fileId || next.username || next.password || next.hash) {
      throw scopeError('PUBLIC_REDIRECT_DENIED');
     }
     record('public-redirect',{hop,http:response.status,host:next.hostname});
     url = next;
     continue;
    }
    record('public-range',{offset,length:last-offset+1,http:response.status});
    if (response.status !== 206 ||
        response.headers.get('content-range') !== 'bytes '+offset+'-'+last+'/'+bytes.length) {
     throw scopeError('PUBLIC_RANGE_UNCONFIRMED');
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body ?? []) {
     size += chunk.byteLength;
     if (size > last-offset+1) throw scopeError('PUBLIC_RANGE_LENGTH');
     chunks.push(chunk);
    }
    if (size !== last-offset+1) throw scopeError('PUBLIC_RANGE_LENGTH');
    pieces.push(Buffer.concat(chunks));
    break;
   }
  }
  if (pieces.length !== ranges.length || hash(Buffer.concat(pieces)) !== descriptor.sha256) {
   throw scopeError('PUBLIC_SHA_MISMATCH');
  }
  record('public-receipt',{checked:true,bytes:bytes.length,sha256:descriptor.sha256});
 } finally {
  // Read back the actual permission if the creation response was interrupted.
  try {
   const listed = await auth(permissionsPath+'?fields=permissions(id,type,role)');
   if (listed.status === 200) {
    const {permissions} = await listed.json();
    const anyone = permissions?.find(value => value.type === 'anyone');
    if (anyone) permissionId = idPart(anyone.id);
   }
  } catch { /* Removal still uses the known permission ID when available. */ }
  try {
   const removed = await auth(permissionsPath+'/'+permissionId,{method:'DELETE'});
   if (![204,404].includes(removed.status)) throw scopeError('PUBLIC_REVOKE_FAILED');
   await adapter.verifyDirectUpload(locator,descriptor);
   record('public-revoked',{checked:true});
  } catch {
   // Report enough to close only the new synthetic file, no capability URL.
   record('public-cleanup-error',{syntheticFileId:fileId});
   throw scopeError('PUBLIC_REVOKE_UNCONFIRMED');
  }
 }
 });
}
probe().catch(error => {
 if (error.code==='DRIVE_SESSION_SCOPE' &&
     ['INVALID_LENGTH','INVALID_URL','ORIGIN_OR_PATH','OPAQUE_ID','QUERY_FIELDS','UPLOAD_TYPE','PRIVATE_CREDENTIAL_SHAPE'].includes(error.sessionReason)) {
  record('session-shape',{code:error.sessionReason,queryKeys:error.queryKeys});
 }
 record('blocked',{code:/^[A-Z][A-Z0-9_]{2,64}$/.test(error?.code ?? '')
   ? error.code : 'PROBE_UNAVAILABLE'});
 process.exitCode = 1;
}).finally(async () => { if (vaultPool) await vaultPool.end(); });
