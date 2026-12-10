import {createCipheriv,createDecipheriv,createHmac,randomBytes,createHash} from 'node:crypto';
import {driveChunkBytes} from './drive_binary.mjs';
import {packageMediaReceiptKey} from '../core/package_manifest.mjs';
import {digest} from '../core/contracts.mjs';
import {fail} from '../core/security.mjs';
import {v2Operation} from './package_admission.mjs';
import {recordTransfer,recordTransferFailure,transferFailureCodes} from './admin_facts.mjs';

export const packageMediaRoutes=new Set(['open-upload','upload-offset','upload-chunk','commit-upload','read-chunk','finish-download','finish-package']);
const prefix='/_staging/transfer/';
export const packageMediaPath=path=>typeof path==='string' && path.startsWith(prefix) && packageMediaRoutes.has(path.slice(prefix.length));
const dataFields={ 'open-upload':[], 'upload-offset':[], 'upload-chunk':['offset','bytes'],
 'commit-upload':[], 'finish-download':[], 'read-chunk':['offset','length'] };
const refFields=['operationId','manifestHash','contentId','revisionId'];
const exact=(body,fields)=>Object.keys(body).length===fields.length && fields.every(key=>Object.hasOwn(body,key));
const primary=(actor,admit,sha)=>[actor.uid,actor.iid,admit.operationId,sha];
const binaryHash=bytes=>createHash('sha256').update(bytes).digest('hex');

export class PackageMedia {
 constructor(admission,store,key) {
  this.admission=admission;
  this.store=store;
  this.key=createHmac('sha256',key).update('p22-package-media-v1').digest();
 }
 #seal(value,id) {
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',this.key,iv);
  cipher.setAAD(Buffer.from(JSON.stringify(id)));
  return Buffer.concat([iv,cipher.update(value,'utf8'),cipher.final(),cipher.getAuthTag()]).toString('base64url');
 }
 #location(row,id) {
  if (!row?.encrypted_session) fail('PACKAGE_UPLOAD_NOT_OPEN',409);
  try {
   const blob=Buffer.from(row.encrypted_session,'base64url');
   const decipher=createDecipheriv('aes-256-gcm',this.key,blob.subarray(0,12));
   decipher.setAAD(Buffer.from(JSON.stringify([...id,row.drive_file_id])));
   decipher.setAuthTag(blob.subarray(-16));
   return {fileId:row.drive_file_id,privateSessionUrl:Buffer.concat([decipher.update(blob.subarray(12,-16)),decipher.final()]).toString()};
  } catch { fail('PACKAGE_UPLOAD_INTEGRITY'); }
 }
 async #state(db,id) {
  return (await db.query(
   'SELECT * FROM p22_stage26.package_media WHERE uid=$1 AND iid=$2 AND operation_id=$3 AND sha256=$4',id,
  )).rows[0];
 }
 async #open(claims,ref) {
  // Reserve an ID before opening a resumable URL, so retries use the same Drive object.
  await this.admission.withFile(claims,ref,'upload',async(db,actor,admit)=>{
   const id=primary(actor,admit,admit.file.sha256);
   if (await this.#state(db,id)) return;
   const fileId=await (await this.store()).allocateId();
   await db.query('INSERT INTO p22_stage26.package_media (uid,iid,operation_id,sha256,drive_file_id) VALUES ($1,$2,$3,$4,$5)',[...id,fileId]);
  });
  return this.admission.withFile(claims,ref,'upload',async(db,actor,admit)=>{
   const id=primary(actor,admit,admit.file.sha256),row=await this.#state(db,id);
   if (row.verified) return {verified:true,sha256:admit.file.sha256,byteLength:admit.file.byteLength};
   const store=await this.store();
   const location=row.encrypted_session ? this.#location(row,id) : await store.begin(admit.file,row.drive_file_id);
   if (!row.encrypted_session) await db.query(
    'UPDATE p22_stage26.package_media SET encrypted_session=$5 WHERE uid=$1 AND iid=$2 AND operation_id=$3 AND sha256=$4',
    [...id,this.#seal(location.privateSessionUrl,[...id,row.drive_file_id])],
   );
   const expiresAtMs=admit.expiresAt;
   return {verified:false, directUpload:store.offerDirectUpload(location,admit.file,{sessionId:admit.operationId,expiresAtMs})};
  });
 }
 async #published(db,file) {
  const source=(await db.query(
     'SELECT drive_file_id FROM p22_stage26.published_media WHERE content_id=$1 AND revision_id=$2 AND sha256=$3 AND byte_length=$4 AND mime=$5',
     [file.contentId,file.revisionId,file.sha256,file.byteLength,file.mime],
    )).rows[0];
    if (!source) fail('PACKAGE_MEDIA_NOT_COMMITTED',409);
  return source;
 }
 async #transfer(claims,action,ref,body) {
  const direction=['read-chunk','finish-download'].includes(action)?'download':'upload';
  return this.admission.withFile(claims,ref,direction,async(db,actor,admit)=>{
   const file=admit.file,id=primary(actor,admit,file.sha256);
   const row=await this.#state(db,id);
   if (action==='finish-download') {
    await this.#published(db,file);
    if (Number(row?.delivered_offset ?? 0)!==file.byteLength) fail('PACKAGE_TRANSFER_INCOMPLETE',409);
    return {verified:true,sha256:file.sha256,byteLength:file.byteLength,
     receiptId:'package-file:'+digest([...id,admit.manifestHash,'download'])};
   }
   if (action==='read-chunk') {
    const source=await this.#published(db,file);
    const {offset,length}=body;
    if (!Number.isSafeInteger(offset) || offset<0 || offset>Number(row?.delivered_offset ?? 0) ||
        !Number.isSafeInteger(length) || length<1 || length>driveChunkBytes || offset+length>file.byteLength) {
     fail('PACKAGE_RANGE_INVALID',422);
    }
    const bytes=await (await this.store()).readRange(source.drive_file_id,file,offset,length);
    if (!Buffer.isBuffer(bytes) || bytes.length!==length) fail('PACKAGE_RANGE_INTEGRITY');
    await db.query(
     'INSERT INTO p22_stage26.package_media(uid,iid,operation_id,sha256,delivered_offset) VALUES ($1,$2,$3,$4,$5) ON CONFLICT(uid,iid,operation_id,sha256) DO UPDATE SET delivered_offset=GREATEST(package_media.delivered_offset,excluded.delivered_offset)',
     [...id,offset+length],
    );
    return {offset,length,bytes:bytes.toString('base64'),sha256:binaryHash(bytes)};
   }
   if (row?.verified) return {verified:true,committed:true,offset:file.byteLength,sha256:file.sha256,byteLength:file.byteLength};
   const location=this.#location(row,id);
   if (action==='upload-offset') {
    const store=await this.store();
    try { return await store.upload(location,file); }
    catch (error) {
     if (error.code!=='DRIVE_UPLOAD_EXPIRED') throw error;
     // The provider explicitly rejected the session and independently confirmed the file is absent.
     const replacement=await store.begin(file,row.drive_file_id);
     await db.query('UPDATE p22_stage26.package_media SET encrypted_session=$5 WHERE uid=$1 AND iid=$2 AND operation_id=$3 AND sha256=$4',
      [...id,this.#seal(replacement.privateSessionUrl,[...id,row.drive_file_id])]);
     return {offset:0,committed:false,directUpload:store.offerDirectUpload(replacement,file,{
      sessionId:admit.operationId,expiresAtMs:admit.expiresAt,
     })};
    }
   }
   if (action==='upload-chunk') {
    const encoded=body.bytes;
    if (typeof encoded!=='string' || !encoded || encoded.length>4*Math.ceil(driveChunkBytes/3)) fail('PACKAGE_CHUNK_INVALID',422);
    const bytes=Buffer.from(encoded,'base64');
    if (bytes.toString('base64')!==encoded || !Number.isSafeInteger(body.offset) || body.offset<0) fail('PACKAGE_CHUNK_INVALID',422);
    return (await this.store()).upload(location,file,body.offset,bytes);
   }
   await (await this.store()).verifyDirectUpload(location,file);
   await db.query(
    'UPDATE p22_stage26.package_media SET verified=true,encrypted_session=NULL WHERE uid=$1 AND iid=$2 AND operation_id=$3 AND sha256=$4',id,
   );
   return {verified:true,sha256:file.sha256,byteLength:file.byteLength};
  });
 }
 async handle(claims,action,body) {
  if (action==='finish-package') return this.#finish(claims,body);
  const fields=dataFields[action];
  if (!fields || !exact(body,[...refFields,...fields])) fail('PACKAGE_OPERATION_INVALID',422);
  const ref=Object.fromEntries(refFields.map(key=>[key,body[key]]));
  let result;
  try {result=await (action==='open-upload'?this.#open(claims,ref):this.#transfer(claims,action,ref,body));}
  catch(error) {
   const repository=this.admission.repository;
   if(repository.adminV1&&transferFailureCodes.has(error.code)) {
    // The failed transport transaction has rolled back. Record only a fresh,
    // authorized observation of the exact admitted operation, never request bytes.
    await this.admission.withFile(claims,ref,null,(db,actor,admit)=>
     recordTransferFailure(repository,db,actor,admit,error.code));
   }
   throw error;
  }
  // Recheck authoritative state after I/O, before disclosing bytes or provider capability.
  await this.admission.authorizeFile(claims,ref);
  return result;
 }
 async #finish(claims,body) {
  if (!exact(body,['operationId','manifestHash'])) fail('PACKAGE_OPERATION_INVALID',422);
  return this.admission.withPackage(claims,body,null,async(db,actor,admit,files)=>{
   const key=packageMediaReceiptKey(actor,admit.operationId);
   const prior=(await db.query('SELECT payload FROM p22_stage26.receipts WHERE key=$1',[key])).rows[0];
   if (prior) return prior.payload;
   const states=new Map();
   for (const file of files) {
    if (!states.has(file.sha256)) states.set(file.sha256,await this.#state(db,primary(actor,admit,file.sha256)));
    const row=states.get(file.sha256);
    if (admit.direction==='download') {
     await this.#published(db,file);
     if (Number(row?.delivered_offset ?? 0)!==file.byteLength) fail('PACKAGE_TRANSFER_INCOMPLETE',409);
     continue;
    }
    if (!row?.verified) fail('PACKAGE_TRANSFER_INCOMPLETE',409);
    const spec=[file.contentId,file.revisionId,file.sha256,file.byteLength,file.mime];
    if (v2Operation(admit.operationId)) {
     await this.admission.v2.commitBlob(db,actor,admit,file,row.drive_file_id);
     continue;
    }
    await db.query('INSERT INTO p22_stage26.published_media VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING',[...spec,row.drive_file_id]);
    const persisted=(await db.query(
     'SELECT 1 FROM p22_stage26.published_media WHERE content_id=$1 AND revision_id=$2 AND sha256=$3 AND byte_length=$4 AND mime=$5',spec,
    )).rows[0];
    if (!persisted) fail('PACKAGE_MEDIA_REVISION_CONFLICT',409);
   }
   const receipt={receiptId:key,operationId:admit.operationId,manifestHash:admit.manifestHash,
    direction:admit.direction,files:files.length,verified:true};
   await db.query('INSERT INTO p22_stage26.receipts(key,fingerprint,payload) VALUES ($1,$2,$3)',[key,admit.manifestHash,receipt]);
   await recordTransfer(this.admission.repository,db,actor,receipt);
   return receipt;
  });
 }
}
