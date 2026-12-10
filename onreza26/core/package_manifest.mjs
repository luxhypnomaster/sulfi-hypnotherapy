import {digest} from './contracts.mjs';
import {fail} from './security.mjs';

export const identifier = value =>
 typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const checksum = value =>
 typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const mime = /^(audio\/(mpeg|mp4|aac|wav|ogg)|video\/(mp4|webm|quicktime)|image\/(png|jpeg|webp)|application\/zip)$/;
const maxFiles = 64;
const maxTotalBytes = 512 * 1024 * 1024;
const fileFields = new Set(['contentId','revisionId','sha256','byteLength','mime']);
export const transferDescriptor = file =>
 Number.isSafeInteger(file.byteLength) && file.byteLength>0 && file.byteLength<=maxTotalBytes &&
 typeof file.mime==='string' && mime.test(file.mime);
export const packageScope = 'client:public';
export const packageMediaReceiptKey=(actor,operationId)=>'package-media:'+digest([actor.uid,actor.iid,operationId]);
export const revisionId = value =>
 typeof value === 'string' && /^sha256-[a-f0-9]{64}$/.test(value);
export const exactFields = (object, keys) =>
 object && typeof object === 'object' && !Array.isArray(object) &&
 Object.keys(object).length === keys.size && Object.keys(object).every(key => keys.has(key));

export function packageManifest(body) {
 const fields=new Set(['operationId','direction','manifestHash','manifest','snapshotId','renew']);
 if (!body || Object.keys(body).some(key=>!fields.has(key)) ||
     !identifier(body.operationId) || (body.renew!==undefined && body.renew!==true) ||
     !['upload','download'].includes(body.direction) || !checksum(body.manifestHash) ||
     (body.direction==='download' ? !revisionId(body.snapshotId) : body.snapshotId!==undefined)) {
  fail('PACKAGE_ADMISSION_INVALID',422);
 }
 const manifest=body.manifest;
 const fieldsForManifest=body.direction==='download'
  ? new Set(['schemaVersion','root','files']) : new Set(['schemaVersion','files']);
 if (!exactFields(manifest,fieldsForManifest) || manifest.schemaVersion!==1 ||
     !Array.isArray(manifest.files) || !manifest.files.length || manifest.files.length>maxFiles) {
  fail('PACKAGE_MANIFEST_INVALID',422);
 }
 if (body.direction==='download' &&
     (!exactFields(manifest.root,new Set(['contentId','revisionId','sha256'])) ||
      !identifier(manifest.root.contentId) || !identifier(manifest.root.revisionId) ||
      !checksum(manifest.root.sha256))) fail('PACKAGE_ROOT_INVALID',422);
 const references=new Set(),physical=new Map();
 for (const file of manifest.files) {
  if (!exactFields(file,fileFields) || !identifier(file.contentId) || !identifier(file.revisionId) ||
      !checksum(file.sha256) || !transferDescriptor(file)) fail('PACKAGE_FILE_INVALID',422);
  const exactRef=file.contentId+':'+file.revisionId;
  if (references.has(exactRef)) fail('PACKAGE_DUPLICATE_REVISION',422);
  references.add(exactRef);
  const descriptor=physical.get(file.sha256);
  if (descriptor && (descriptor.byteLength!==file.byteLength || descriptor.mime!==file.mime)) {
   fail('PACKAGE_HASH_DESCRIPTOR_CONFLICT',422);
  }
  physical.set(file.sha256,file);
 }
 const bytes=[...physical.values()].reduce((total,file)=>total+file.byteLength,0);
 if (bytes>maxTotalBytes || digest(manifest)!==body.manifestHash) fail('PACKAGE_MANIFEST_MISMATCH',422);
 const {renew,...request}=body;
 return {bytes,files:manifest.files.length,fingerprint:digest(request)};
}
