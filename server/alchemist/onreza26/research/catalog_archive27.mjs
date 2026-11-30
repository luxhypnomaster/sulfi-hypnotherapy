import {createHash} from 'node:crypto';
import backup from '../../experimental/backup22.cjs';
import {digest,validateSnapshot} from '../core/contracts.mjs';
import {driveChunkBytes} from '../adapters/drive_binary.mjs';
import {packageScope,transferDescriptor} from '../core/package_manifest.mjs';
import {checkSession,fail} from '../core/security.mjs';

const archiveKind='p22-catalog-only-v1', mediaArchiveKind='p22-catalog-media-v1';
const maxMediaBytes=8*1024*1024;
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');

function mediaIndex(snapshot) {
 const unique=new Map();
 let bytes=0;
 for (const item of snapshot.items.filter(value=>value.mime!==undefined)) {
  if (!transferDescriptor(item)) fail('CATALOG_ARCHIVE_MEDIA_INVALID',422);
  const known=unique.get(item.sha256);
  if (known) {
   if (known.byteLength!==item.byteLength || known.mime!==item.mime) fail('CATALOG_ARCHIVE_MEDIA_CONFLICT',422);
   continue;
  }
  bytes+=item.byteLength;
  if (bytes>maxMediaBytes) fail('CATALOG_ARCHIVE_MEDIA_LIMIT',422);
  unique.set(item.sha256,item);
 }
 return unique;
}

function assertCatalog(head,snapshot) {
 if (head?.scope!==packageScope || snapshot?.scope!==packageScope ||
     head.catalogRevision!==snapshot.catalogRevision ||
     head.snapshotHash!==digest(snapshot) || head.snapshotId!=='sha256-'+head.snapshotHash) {
  fail('CATALOG_ARCHIVE_INTEGRITY',422);
 }
 validateSnapshot(snapshot);
}

// Optional source accepts the same private range adapter as package downloads.
export async function captureCatalogArchive(repository, claims, key, destination, {mediaStore}={}) {
 const actor=await repository.session(claims.sid);
 checkSession(actor,claims,repository.clock());
 if (!['OWNER','ADMIN'].includes(actor.role)) fail('CATALOG_ARCHIVE_DENIED',403);
 const head=await repository.readPublicCatalog(claims,{scope:packageScope});
 const snapshot=await repository.readPublicCatalog(claims,{scope:packageScope,snapshotId:head.snapshotId});
 assertCatalog(head,snapshot);
 const groups=Object.fromEntries(backup.groups.map(name=>[name,null])), files=[];
 groups.catalog={kind:mediaStore?mediaArchiveKind:archiveKind,head,snapshot};
 if (mediaStore) {
  if (destination?.privateVerified!==true) fail('PRIVATE_BACKUP_DESTINATION_REQUIRED',403);
  const unique=mediaIndex(snapshot);
  const physical=await repository.transaction(async db=>{
   const current=await repository.session(claims.sid,db);
   checkSession(current,claims,repository.clock());
   if (!['OWNER','ADMIN'].includes(current.role)) fail('CATALOG_ARCHIVE_DENIED',403);
   const ids=new Map();
   for (const item of snapshot.items.filter(value=>value.mime!==undefined)) {
    const row=(await db.query(
     'SELECT drive_file_id FROM p22_stage26.published_media WHERE content_id=$1 AND revision_id=$2 AND sha256=$3 AND byte_length=$4 AND mime=$5',
     [item.contentId,item.revisionId,item.sha256,item.byteLength,item.mime],
    )).rows[0];
    if (!row) fail('CATALOG_ARCHIVE_MEDIA_MISSING',422);
    ids.set(item.sha256,row.drive_file_id);
   }
   return ids;
  });
  for (const [sha,item] of unique) {
   const chunks=[];
   const file={contentId:item.contentId,revisionId:item.revisionId,sha256:sha,
    byteLength:item.byteLength,mime:item.mime};
   for (let offset=0;offset<item.byteLength;offset+=driveChunkBytes) {
    const length=Math.min(driveChunkBytes,item.byteLength-offset);
    const chunk=await mediaStore.readRange(physical.get(sha),file,offset,length);
    if (!Buffer.isBuffer(chunk) || chunk.length!==length) fail('CATALOG_ARCHIVE_MEDIA_LENGTH',422);
    chunks.push(chunk);
   }
   const bytes=Buffer.concat(chunks,item.byteLength);
   if (hash(bytes)!==sha) fail('CATALOG_ARCHIVE_MEDIA_HASH',422);
   files.push({path:'media/'+sha,bytes});
  }
  const current=await repository.readPublicCatalog(claims,{scope:packageScope});
  if (current.snapshotId!==head.snapshotId) fail('HEAD_CHANGED',409);
 }
 return backup.verifiedPrivateBackup(backup.pack(groups,files),key,destination);
}

export function inspectCatalogArchive(bytes,key) {
 const archive=backup.decrypt(bytes,key);
 const {kind,head,snapshot}=archive.groups.catalog ?? {};
 if (![archiveKind,mediaArchiveKind].includes(kind) ||
     backup.groups.some(name=>name!=='catalog' && archive.groups[name]!==null)) {
  fail('CATALOG_ARCHIVE_SCOPE',422);
 }
 assertCatalog(head,snapshot);
 const unique=kind===archiveKind?new Map():mediaIndex(snapshot);
 if (archive.files.length!==unique.size || archive.files.some(file=>
     file.path!=='media/'+file.sha256 || unique.get(file.sha256)?.byteLength!==file.bytes)) {
  fail('CATALOG_ARCHIVE_MEDIA_MISMATCH',422);
 }
 return {head,snapshot,manifestHash:archive.manifestHash,scope:kind};
}
