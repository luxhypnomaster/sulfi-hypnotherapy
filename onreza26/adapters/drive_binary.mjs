import {fail} from '../core/security.mjs';
import {createDriveAccessToken} from './drive_oauth.mjs';

const origin = 'https://www.googleapis.com';
const resumePath = '/upload/drive/v3/files';
const metadataFields = 'id,parents,trashed,shared,mimeType,size,sha256Checksum,permissions(id,type,role,allowFileDiscovery)';
const idPattern = /^[\w-]{1,180}$/;
const shaPattern = /^[a-f0-9]{64}$/;
const mimePattern = /^(audio\/(mpeg|mp4|aac|wav|ogg)|video\/(mp4|webm|quicktime)|image\/(png|jpeg|webp)|application\/(zip|octet-stream))$/;
export const driveChunkBytes = 256 * 1024;
const grantLifetimeMs = 15 * 60 * 1000;
const isId = value => typeof value === 'string' && idPattern.test(value);

function validateDescriptor(value) {
 if (!value || !Number.isSafeInteger(value.byteLength) || value.byteLength < 1 ||
     typeof value.mime !== 'string' || !mimePattern.test(value.mime) ||
     typeof value.sha256 !== 'string' || !shaPattern.test(value.sha256)) {
  fail('INVALID_DESCRIPTOR',422);
 }
}

function validateGrant(id, expiresAtMs, now) {
 if (!isId(id) || !Number.isSafeInteger(expiresAtMs) ||
     expiresAtMs <= now || expiresAtMs > now + grantLifetimeMs) {
  fail('DRIVE_GRANT_INVALID',422);
 }
}

function validateLocation(value) {
 const reject=(reason,queryKeys)=>{
  throw Object.assign(new Error('DRIVE_SESSION_SCOPE'),{code:'DRIVE_SESSION_SCOPE',sessionReason:reason,queryKeys});
 };
 if (typeof value !== 'string' || value.length > 2048) reject('INVALID_LENGTH');
 let endpoint;
 try { endpoint = new URL(value); } catch { reject('INVALID_URL'); }
 if (endpoint.origin !== origin || endpoint.pathname !== resumePath ||
     endpoint.username || endpoint.password || endpoint.hash) reject('ORIGIN_OR_PATH');
 const uploadId = endpoint.searchParams.getAll('upload_id');
 const uploadType = endpoint.searchParams.getAll('uploadType');
 const sessionCredentials = endpoint.searchParams.getAll('session_crd');
 // Provider-issued upload capabilities are longer than Drive object IDs.
 if (uploadId.length !== 1 || !/^[A-Za-z0-9_-]{1,512}$/.test(uploadId[0])) reject('OPAQUE_ID');
 if ([...endpoint.searchParams.keys()].some(k => !['uploadType','upload_id','session_crd'].includes(k))) {
  const queryKeys=[...new Set(endpoint.searchParams.keys())]
   .map(key=>/^[A-Za-z][A-Za-z_-]{0,29}$/.test(key) ? key : 'REDACTED').slice(0,10);
  reject('QUERY_FIELDS',queryKeys);
 }
 if (uploadType.length>1 || (uploadType.length===1 && uploadType[0]!=='resumable')) {
  reject('UPLOAD_TYPE');
 }
 if (sessionCredentials.length>1 ||
     sessionCredentials.some(value=>!(/^[A-Za-z0-9_.~+/=-]{1,1500}$/).test(value))) reject('PRIVATE_CREDENTIAL_SHAPE');
 return endpoint;
}

async function bodyBounded(response, maxBytes) {
 const chunks = [];
 let length = 0;
 for await (const chunk of response.body ?? []) {
  length += chunk.byteLength;
  if (length > maxBytes) fail('DRIVE_RESPONSE_LIMIT');
  chunks.push(Buffer.from(chunk));
 }
 return Buffer.concat(chunks);
}

async function jsonBody(response) {
 try { return JSON.parse(await bodyBounded(response,16384)); }
 catch { fail('DRIVE_INVALID_RESPONSE'); }
}

export class DriveBinaryStore {
 constructor({folderId, ownerPermissionId, accessToken, oauth, request = fetch, clock = Date.now}) {
  if (oauth !== undefined && accessToken !== undefined) fail('DRIVE_GATEWAY_CONFIG_REQUIRED');
  const credential = oauth === undefined ? accessToken : createDriveAccessToken(oauth);
  if (!isId(folderId) || !isId(ownerPermissionId) ||
      typeof credential !== 'function') fail('DRIVE_GATEWAY_CONFIG_REQUIRED');
  Object.assign(this,{folderId,ownerPermissionId,accessToken:credential,request,clock});
 }

 async #send(endpoint, options = {}, timeoutMs=20000) {
  let token;
  try { token = await this.accessToken(); } catch { fail('DRIVE_AUTH_REQUIRED'); }
  if (typeof token !== 'string' || !/^[A-Za-z0-9_.-]{20,4096}$/.test(token)) fail('DRIVE_AUTH_REQUIRED');
  let response;
  try {
   response = await this.request(endpoint,{
    ...options,
    headers:{...options.headers,Authorization:'Bearer '+token},
    redirect:'manual', signal:options.signal
     ? AbortSignal.any([options.signal,AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
   });
  } catch { fail('DRIVE_NETWORK'); }
  if (response.status === 429 || response.status >= 500) fail('DRIVE_RETRY_REQUIRED');
  if (response.status === 401 || response.status === 403) fail('DRIVE_AUTH_REQUIRED');
  return response;
 }

 async #readMetadata(id, publicRead = false, includeVersion = false) {
  if (!isId(id)) fail('DRIVE_ID_INVALID');
  const params = new URLSearchParams({fields:metadataFields+(includeVersion?',version':'')});
  const response = await this.#send(origin+'/drive/v3/files/'+encodeURIComponent(id)+'?'+params);
  if (response.status === 404) fail('DRIVE_FILE_NOT_FOUND',404);
  if (response.status !== 200) fail('DRIVE_METADATA_FAILED');
  const row = await jsonBody(response);
  const permissions = Array.isArray(row?.permissions) ? row.permissions : [];
  const owner = permissions.find(permission => permission?.id === this.ownerPermissionId &&
   permission.type === 'user' && permission.role === 'owner');
  const links = permissions.filter(permission => permission?.type === 'anyone' &&
   permission.role === 'reader' && permission.allowFileDiscovery === false);
  if (row?.id !== id || row.trashed !== false || row.shared !== publicRead ||
      !owner || permissions.length !== (publicRead ? 2 : 1) ||
      links.length !== (publicRead ? 1 : 0)) {
   const scopeReasons = [
    ...(row?.id !== id ? ['FILE_ID'] : []),
    ...(row?.trashed !== false ? ['TRASH_STATE'] : []),
    ...(row?.shared !== publicRead ? ['SHARED_STATE'] : []),
    ...(!owner ? ['OWNER_PERMISSION'] : []),
    ...(permissions.length !== (publicRead ? 2 : 1) ? ['PERMISSION_COUNT'] : []),
    ...(links.length !== (publicRead ? 1 : 0) ? ['LINK_PERMISSION'] : []),
   ];
   console.warn(JSON.stringify({event:'DRIVE_PRIVATE_SCOPE',scopeReasons}));
   throw Object.assign(new Error('DRIVE_PRIVATE_SCOPE'), {
    code:'DRIVE_PRIVATE_SCOPE',status:503,scopeReasons,
   });
  }
  return row;
 }

 async storageQuota() {
  await this.checkFolder();
  const response=await this.#send(origin+'/drive/v3/about?fields=storageQuota(limit,usage)');
  if(response.status!==200) fail('DRIVE_QUOTA_UNAVAILABLE');
  const {storageQuota}=await jsonBody(response);
  const {limit=null,usage}=storageQuota??{};
  const byteCount=value=>typeof value==='string' && /^(?:0|[1-9][0-9]{0,19})$/.test(value);
  if (!byteCount(usage) || (limit!==null && !byteCount(limit))) fail('DRIVE_QUOTA_UNAVAILABLE');
  return {usedBytes:usage,limitBytes:limit};
 }

 async backupFreeBytes() {
  const {usedBytes,limitBytes}=await this.storageQuota();
  if (limitBytes===null) return null;
  const remaining=BigInt(limitBytes)-BigInt(usedBytes);
  return remaining>0n ? remaining : 0n;
 }

 async checkFolder() {
  const folder = await this.#readMetadata(this.folderId);
  if (folder.mimeType !== 'application/vnd.google-apps.folder') fail('DRIVE_FOLDER_REQUIRED');
 }

 async #checkFile(id, descriptor, verifyHash, publicRead = false, includeVersion = false) {
  const row = await this.#readMetadata(id, publicRead, includeVersion);
  if (!Array.isArray(row.parents) || row.parents.length !== 1 ||
      row.parents[0] !== this.folderId || row.mimeType !== descriptor.mime ||
      row.size !== String(descriptor.byteLength)) fail('DRIVE_METADATA_MISMATCH');
  if (verifyHash && (!shaPattern.test(row.sha256Checksum ?? '') ||
      row.sha256Checksum !== descriptor.sha256)) fail('DRIVE_CHECKSUM_MISMATCH',422);
  return row;
 }

 // These offers are issued only by the operation that already admitted the
 // immutable package. Neither method grants Drive permissions.
 async offerPublicDownload(fileId, descriptor, {assetRevisionId, expiresAtMs}) {
  validateDescriptor(descriptor);
  validateGrant(assetRevisionId, expiresAtMs, this.clock());
  await this.checkFolder();
  await this.#checkFile(fileId, descriptor, true, true);
  return {
   kind:'drive-public-v1',fileId,assetRevisionId,expiresAtMs,
   byteLength:descriptor.byteLength,sha256:descriptor.sha256,
   url:'https://drive.google.com/uc?export=download&id='+encodeURIComponent(fileId),
  };
 }

 offerDirectUpload(privateLocation, descriptor, {sessionId, expiresAtMs}) {
  validateDescriptor(descriptor);
  validateGrant(sessionId,expiresAtMs,this.clock());
  if (!isId(privateLocation?.fileId)) fail('DRIVE_ID_INVALID');
  const url = validateLocation(privateLocation.privateSessionUrl);
  // The provider-specific credential is server-only, even in Testing.
  url.searchParams.delete('session_crd');
  return {kind:'drive-resumable-v1',sessionId,expiresAtMs,
   byteLength:descriptor.byteLength,sha256:descriptor.sha256,url:url.href};
 }

 async verifyDirectUpload(privateLocation, descriptor) {
  validateDescriptor(descriptor);
  if (!isId(privateLocation?.fileId)) fail('DRIVE_ID_INVALID');
  await this.checkFolder();
  await this.#checkFile(privateLocation.fileId, descriptor, true);
  return {byteLength:descriptor.byteLength,sha256:descriptor.sha256};
 }

 // Caller persists this private result in the authorized SQL operation, never in wire DTOs.
 async begin(descriptor, allocatedId) {
  validateDescriptor(descriptor);
  if (!isId(allocatedId)) fail('DRIVE_ID_INVALID');
  await this.checkFolder();
  const result = await this.#send(origin+resumePath+'?uploadType=resumable',{
   method:'POST',
   headers:{'Content-Type':'application/json','X-Upload-Content-Type':descriptor.mime,
    'X-Upload-Content-Length':String(descriptor.byteLength)},
   body:JSON.stringify({id:allocatedId,name:'asset-'+allocatedId,mimeType:descriptor.mime,parents:[this.folderId]}),
  });
  if (result.status !== 200) fail('DRIVE_BEGIN_FAILED');
  const url = validateLocation(result.headers.get('Location'));
  return {fileId:allocatedId, privateSessionUrl:url.href};
 }

 async allocateId() {
  await this.checkFolder();
  const response = await this.#send(origin+'/drive/v3/files/generateIds?count=1&space=drive&fields=ids');
  if (response.status !== 200) fail('DRIVE_ID_ALLOCATION_FAILED');
  const value = await jsonBody(response);
  if (!Array.isArray(value?.ids) || value.ids.length !== 1 || !isId(value.ids[0])) fail('DRIVE_ID_ALLOCATION_FAILED');
  return value.ids[0];
 }

 async upload(privateLocation, descriptor, offset = null, bytes = null) {
  validateDescriptor(descriptor);
  if (!isId(privateLocation?.fileId)) fail('DRIVE_ID_INVALID');
  const url = validateLocation(privateLocation.privateSessionUrl);
  const statusOnly = offset === null && bytes === null;
  if (!statusOnly && (!Number.isSafeInteger(offset) || offset < 0 ||
      !Buffer.isBuffer(bytes) || !bytes.length || bytes.length > driveChunkBytes ||
      offset + bytes.length > descriptor.byteLength ||
      (offset + bytes.length < descriptor.byteLength && bytes.length !== driveChunkBytes))) {
   fail('DRIVE_CHUNK_INVALID',422);
  }
  await this.checkFolder();
  const range = statusOnly ? 'bytes */' + descriptor.byteLength
    : 'bytes '+offset+'-'+(offset+bytes.length-1)+'/'+descriptor.byteLength;
  const result = await this.#send(url,{
   method:'PUT',headers:{'Content-Type':descriptor.mime,'Content-Range':range},
   body:statusOnly ? Buffer.alloc(0) : bytes,
  });
  if (result.status === 308) {
   const header = result.headers.get('Range');
   const match = header == null ? null : /^bytes=0-(\d+)$/.exec(header);
   if (header != null && !match) fail('DRIVE_OFFSET_INVALID');
   const next = match ? Number(match[1])+1 : 0;
   if (!Number.isSafeInteger(next) || next < (offset ?? 0) ||
       next >= descriptor.byteLength ||
       (!statusOnly && next > offset+bytes.length)) fail('DRIVE_OFFSET_INVALID');
   return {offset:next,committed:false};
  }
  if (result.status === 404 || result.status === 410) {
   // A provider commit may already exist after a lost final response.
   try { await this.#checkFile(privateLocation.fileId, descriptor, true); }
   catch (error) {
    if (error.code === 'DRIVE_FILE_NOT_FOUND') fail('DRIVE_UPLOAD_EXPIRED',410);
    throw error;
   }
  } else {
   if (![200,201].includes(result.status)) fail('DRIVE_WRITE_FAILED');
   const receipt = await jsonBody(result);
   if (receipt.id !== privateLocation.fileId) fail('DRIVE_FILE_ID_MISMATCH');
   await this.#checkFile(privateLocation.fileId, descriptor, true);
  }
  return {offset:descriptor.byteLength,committed:true};
 }

 async capsuleObjectVersion(fileId,descriptor) {
  if (descriptor.mime!=='application/zip') fail('CAPSULE_DESCRIPTOR_INVALID',422);
  return this.verifiedObjectVersion(fileId,descriptor);
 }

 async verifiedObjectVersion(fileId,descriptor) {
  validateDescriptor(descriptor);
  await this.checkFolder();
  const {version}=await this.#checkFile(fileId,descriptor,true,false,true);
  // Optional diagnostic metadata, not proof of byte identity or an admission condition.
  return typeof version==='string' && /^[1-9][0-9]{0,19}$/.test(version) ? version : null;
 }

 async openCapsuleObject(fileId,descriptor,{signal}={}) {
  const version=await this.capsuleObjectVersion(fileId,descriptor);
  const response=await this.#send(origin+'/drive/v3/files/'+encodeURIComponent(fileId)+'?alt=media',{
   headers:{'Accept-Encoding':'identity'},signal,
  },120000);
  const length=response.headers.get('Content-Length'),encoding=response.headers.get('Content-Encoding');
  if (response.status!==200 || !response.body || response.headers.has('Content-Range') ||
      (length!==null && length!==String(descriptor.byteLength)) || (encoding!==null && encoding!=='identity')) {
   await response.body?.cancel();
   fail('CAPSULE_STORAGE_READ_FAILED');
  }
  return {version,stream:response.body};
 }

 async readRange(fileId, descriptor, offset, length) {
  validateDescriptor(descriptor);
  if (!Number.isSafeInteger(offset) || offset < 0 ||
      !Number.isSafeInteger(length) || length < 1 || length > driveChunkBytes ||
      offset + length > descriptor.byteLength) fail('DRIVE_RANGE_INVALID',422);
  await this.checkFolder();
  await this.#checkFile(fileId, descriptor, true);
  const end = offset+length-1;
  const result = await this.#send(origin+'/drive/v3/files/'+encodeURIComponent(fileId)+'?alt=media',{
   headers:{Range:'bytes='+offset+'-'+end},
  });
  if (!((result.status === 206 && result.headers.get('Content-Range') ===
      'bytes '+offset+'-'+end+'/'+descriptor.byteLength) ||
      (result.status === 200 && result.headers.get('Content-Range') === null &&
       offset === 0 && length === descriptor.byteLength))) {
   fail('DRIVE_RANGE_MISMATCH');
  }
  const bytes = await bodyBounded(result,length);
  if (bytes.length !== length) fail('DRIVE_RANGE_SIZE');
  return bytes;
 }
}
