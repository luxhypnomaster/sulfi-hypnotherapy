import {createHash} from 'node:crypto';
import {mkdtemp,open,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {crc32} from 'node:zlib';
import yauzl from 'yauzl';
import {digest} from './contracts.mjs';
import {capsuleClosure,capsuleList,capsuleSha,parseCapsuleJson} from './capsule_models.mjs';
import {exactFields,transferDescriptor} from './package_manifest.mjs';
import {fail} from './security.mjs';

export const capsuleValidatorVersion='capsule-v1-dart-models-1';
const maxEntries=16002;
const maxManifest=32*1024*1024;
const maxExpanded=512*1024*1024;
const blobPath=/^blobs\/([a-f0-9]{64})$/;
const manifestFields=new Set(['format','schema','databaseSchema','scope','id','originalTitle','exportedAt',
 'catalogOrigins','records','files','dependencies']);
const descriptorFields=new Set(['path','sha256','bytes']);
const decode=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});

async function entryBytes(zip,entry,{collect,signal}) {
 const hash=createHash('sha256'),chunks=[];
 let length=0,crc=0;
 const stream=await zip.openReadStreamPromise(entry);
 for await (const chunk of stream) {
  signal?.throwIfAborted();
  length+=chunk.byteLength;
  if (length>entry.uncompressedSize) fail('CAPSULE_LIMIT',422);
  hash.update(chunk);
  crc=crc32(chunk,crc);
  if (collect) chunks.push(chunk);
 }
 if (length!==entry.uncompressedSize || crc!==entry.crc32) fail('CAPSULE_ZIP_INTEGRITY',422);
 return collect ? decode.decode(Buffer.concat(chunks,length)) : hash.digest('hex');
}

async function parseZip(path,signal) {
 const zip=await yauzl.openPromise(path,{strictFileNames:true,validateEntrySizes:true});
 try {
  if (zip.entryCount<1 || zip.entryCount>maxEntries) fail('CAPSULE_LIMIT',422);
  const seen=new Set(),files=new Map();
  let manifest,expanded=0;
  const spans=[];
  for await (const entry of zip.eachEntry()) {
   signal?.throwIfAborted();
   const name=entry.fileName,match=name.match(blobPath),directory=name==='blobs/';
   const mode=(entry.externalFileAttributes>>>16)&0xf000;
   if (seen.has(name) || (!match && !directory && name!=='manifest.json') ||
       (mode!==0 && mode!==(directory?0x4000:0x8000)) ||
       ![0,8].includes(entry.compressionMethod) || (entry.generalPurposeBitFlag & ~0x080e)!==0) {
    fail('CAPSULE_ZIP_ENTRY_INVALID',422);
   }
   seen.add(name);
   expanded+=entry.uncompressedSize;
   if (expanded>maxExpanded || (name==='manifest.json' && entry.uncompressedSize>maxManifest)) fail('CAPSULE_LIMIT',422);
   const header=await zip.readLocalFileHeaderPromise(entry);
   if (!header.fileName.equals(entry.fileNameRaw) ||
       header.compressionMethod!==entry.compressionMethod ||
       header.generalPurposeBitFlag!==entry.generalPurposeBitFlag ||
       ((header.generalPurposeBitFlag & 8)===0 &&
        (header.crc32!==entry.crc32 || header.compressedSize!==entry.compressedSize ||
         header.uncompressedSize!==entry.uncompressedSize))) fail('CAPSULE_ZIP_INTEGRITY',422);
   spans.push([entry.relativeOffsetOfLocalHeader,header.fileDataStart+entry.compressedSize]);
   if (directory) {
    if (entry.uncompressedSize!==0 || entry.crc32!==0) fail('CAPSULE_ZIP_ENTRY_INVALID',422);
    // Dart emits the optional directory marker as DEFLATE with zero bytes.
    if (entry.compressedSize===0) continue;
   }
   if (name==='manifest.json') manifest=parseCapsuleJson(await entryBytes(zip,entry,{collect:true,signal}));
   else {
    const hash=await entryBytes(zip,entry,{collect:false,signal});
    if (match) {
     if (hash!==match[1] || entry.uncompressedSize<=0) fail('CAPSULE_BLOB_INTEGRITY',422);
     files.set(hash,entry.uncompressedSize);
    }
   }
  }
  spans.sort(([a],[b])=>a-b);
  if (spans.some(([offset],i)=>i>0 && offset<spans[i-1][1])) fail('CAPSULE_ZIP_INTEGRITY',422);
  return inspectCapsuleManifest(manifest,files);
 } finally { zip.close(); }
}

export function inspectCapsuleManifest(manifest,files) {
  if (!manifest || manifest.format!=='sulfi-capsule' || manifest.schema!==1 ||
      ![6,7,8,9].includes(manifest.databaseSchema)) fail('CAPSULE_SCHEMA_UNSUPPORTED',422);
  if (Object.keys(manifest).some(key=>!manifestFields.has(key)) ||
      !['track','module','template','full','catalog-selection'].includes(manifest.scope) ||
      (manifest.originalTitle!==undefined && typeof manifest.originalTitle!=='string') ||
      (manifest.exportedAt!==undefined && typeof manifest.exportedAt!=='string')) {
   fail('CAPSULE_MANIFEST_INVALID',422);
  }
  const {id,...identity}=manifest;
  if (!capsuleSha(id) || digest(identity)!==id) fail('CAPSULE_MANIFEST_INTEGRITY',422);
  const declared=capsuleList(manifest.files);
  const hashes=new Set();
  for (const file of declared) {
   if (!exactFields(file,descriptorFields) || !capsuleSha(file.sha256) ||
       file.path!=='blobs/'+file.sha256 || files.get(file.sha256)!==file.bytes ||
       hashes.has(file.sha256)) fail('CAPSULE_BLOB_REFERENCE_MISMATCH',422);
   hashes.add(file.sha256);
  }
  if (hashes.size!==files.size) fail('CAPSULE_BLOB_REFERENCE_MISMATCH',422);
  return {manifestId:id,databaseSchema:manifest.databaseSchema,...capsuleClosure(manifest,files)};
}

export async function inspectCapsuleStream(stream,descriptor,{signal}={}) {
 if (!transferDescriptor(descriptor) || descriptor.mime!=='application/zip' || !capsuleSha(descriptor.sha256)) {
  fail('CAPSULE_DESCRIPTOR_INVALID',422);
 }
 if (!stream || typeof stream[Symbol.asyncIterator]!=='function') fail('CAPSULE_STORAGE_READ_FAILED');
 const temp=await mkdtemp(join(tmpdir(),'p22-proof-'));
 try {
  const path=join(temp,'source.zip');
  const target=await open(path,'wx',0o600);
  try {
   const hash=createHash('sha256');
   let length=0;
   for await (const chunk of stream) {
    signal?.throwIfAborted();
    if (!(chunk instanceof Uint8Array)) fail('CAPSULE_STORAGE_READ_FAILED');
    length+=chunk.byteLength;
    if (length>descriptor.byteLength) fail('CAPSULE_OBJECT_MISMATCH',409);
    hash.update(chunk);
    await target.writeFile(chunk);
   }
   if (length!==descriptor.byteLength || hash.digest('hex')!==descriptor.sha256) fail('CAPSULE_OBJECT_MISMATCH',409);
  } finally { await target.close(); }
  try {
   signal?.throwIfAborted();
   return await parseZip(path,signal);
  } catch (error) {
   if (error.status || signal?.aborted) throw error;
   fail('CAPSULE_ZIP_INVALID',422);
  }
 } finally { await rm(temp,{recursive:true,force:true}); }
}
