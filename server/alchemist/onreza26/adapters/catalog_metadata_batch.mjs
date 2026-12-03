import {createHmac} from 'node:crypto';
import {digest} from '../core/contracts.mjs';
import {matchesMetadataPreview,metadataRevision,parseMetadataEdit} from '../core/catalog_metadata.mjs';
import {exactFields,identifier,packageScope} from '../core/package_manifest.mjs';
import {checkSession,fail} from '../core/security.mjs';

const baseFields=['scope','expectedCatalogRevision','targets'];
const targetFields=new Set(['contentId','revisionId','expectedMetadataRevisionId','metadata']);

function parseBatch(body,apply) {
 if (body.scope!==packageScope) fail('SCOPE_DENIED',403);
 const fields=apply ? [...baseFields,'requestId','previewId'] : baseFields;
 if (!exactFields(body,new Set(fields)) || !Array.isArray(body.targets) || !body.targets.length || body.targets.length>20 ||
     (apply && (!identifier(body.requestId) || typeof body.previewId!=='string' ||
      !/^[a-f0-9]{64}$/.test(body.previewId)))) fail('INVALID_METADATA_BATCH',422);
 const {scope,expectedCatalogRevision}=body;
 const seen=new Set();
 const targets=body.targets.map(target=>{
  if (!exactFields(target,targetFields)) fail('INVALID_METADATA_BATCH',422);
  parseMetadataEdit({scope,expectedCatalogRevision,...target},false);
  if (seen.has(target.contentId)) fail('DUPLICATE_METADATA_TARGET',422);
  seen.add(target.contentId);
  return target;
 }).sort((a,b)=>a.contentId<b.contentId ? -1 : a.contentId===b.contentId ? 0 : 1);
 return {...body,targets};
}

export async function editMetadataBatch(repository,claims,body,{apply,previewKey}) {
 const q=parseBatch(body,apply);
 const fingerprint=apply ? digest(q) : null;
 const receiptId=apply ? 'catalog-metadata-batch:'+digest([claims.sub,claims.iid,q.requestId]) : null;
 try {
  return await repository.transaction(async db=>{
   const actor=await repository.session(claims.sid,db);
   checkSession(actor,claims,repository.clock());
   if (!['OWNER','ADMIN'].includes(actor.role)) fail('PUBLISH_DENIED',403);
   if (apply) {
    const prior=(await db.query('SELECT fingerprint,payload FROM p22_stage26.receipts WHERE key=$1',[receiptId])).rows[0];
    if (prior) {
     if (prior.fingerprint!==fingerprint) fail('IDEMPOTENCY_CONFLICT',409);
     return prior.payload;
    }
   }
   const current=(await db.query('SELECT version,payload FROM p22_stage26.heads WHERE scope=$1'+
    (apply?' FOR UPDATE':''),[q.scope])).rows[0];
   if (Number(current?.version)!==q.expectedCatalogRevision) fail('REVISION_CONFLICT',409);
   const head=current.payload;
   if (head.scope!==q.scope || head.catalogRevision!==q.expectedCatalogRevision) fail('HEAD_INTEGRITY_FAILURE');
   const previous=await repository.catalogSnapshot(db,head);
   const byId=new Map(previous.items.map(item=>[item.contentId,item]));
   const replacements=new Map();
   const targets=q.targets.map(target=>{
    const item=byId.get(target.contentId);
    if (!item || item.revisionId!==target.revisionId) fail('CATALOG_REVISION_NOT_CURRENT',409);
    const currentRevision=item.metadataRevisionId??null;
    if (currentRevision!==target.expectedMetadataRevisionId) fail('METADATA_REVISION_CONFLICT',409);
    const metadataRevisionId=metadataRevision(q.scope,item,target.metadata);
    const changed=currentRevision!==metadataRevisionId;
    if (changed) replacements.set(item.contentId,{...item,...target.metadata,metadataRevisionId});
    return {...target,sha256:item.sha256,metadataRevisionId,changed};
   });
   const preview={scope:q.scope,snapshotId:head.snapshotId,expectedCatalogRevision:q.expectedCatalogRevision,targets};
   const authority=[actor.uid,actor.iid,actor.roleVersion,actor.installationGeneration];
   const previewId=createHmac('sha256',previewKey).update('p22-metadata-batch-preview-v1:')
    .update(digest({authority,preview})).digest('hex');
   if (!apply) return {source:'authoritative-sql',previewId,preview};
   if (!matchesMetadataPreview(q.previewId,previewId)) fail('METADATA_PREVIEW_CHANGED',409);
   const committed=replacements.size ? await repository.commitCatalogSnapshot(db,{
    ...previous,catalogRevision:head.catalogRevision+1,createdAt:new Date(repository.clock()*1000).toISOString(),
    items:previous.items.map(item=>replacements.get(item.contentId)??item),
   }) : head;
   const receipt={source:'authoritative-sql',receiptId,requestId:q.requestId,head:committed,targets};
   await db.query('INSERT INTO p22_stage26.receipts VALUES($1,$2,$3)',[receiptId,fingerprint,receipt]);
   return receipt;
  });
 } catch (error) {
  if (error.code==='40001' || error.code==='23505') fail('METADATA_BATCH_CONCURRENT_WRITE',409);
  throw error;
 }
}
