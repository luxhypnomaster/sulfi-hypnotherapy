import {createHmac} from 'node:crypto';
import {digest,buildCatalogProjectionV2} from '../core/contracts.mjs';
import {matchesMetadataPreview,metadataRevision,parseMetadataEdit,parseProjectionMetadataEdit,projectionMetadataSource,projectionRefKey,qualifiedProjectionSource} from '../core/catalog_metadata.mjs';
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
   const committed=replacements.size ? await repository.commitCatalogMutation(db,{
    ...previous,catalogRevision:head.catalogRevision+1,createdAt:new Date(repository.clock()*1000).toISOString(),
    items:previous.items.map(item=>replacements.get(item.contentId)??item),
   },head) : head;
   const receipt={source:'authoritative-sql',receiptId,requestId:q.requestId,head:committed,targets};
   await db.query('INSERT INTO p22_stage26.receipts VALUES($1,$2,$3)',[receiptId,fingerprint,receipt]);
   return receipt;
  });
 } catch (error) {
  if (error.code==='40001' || error.code==='23505') fail('METADATA_BATCH_CONCURRENT_WRITE',409);
  throw error;
 }
}

// Source candidate for the explicit schemaVersion:2 variant of the existing
// protected metadata-batch preview/apply routes. Seed is derived from the
// complete exact current canonical catalog under the existing R1 authority.
export async function editProjectionMetadataBatch(repository,claims,body,{apply,previewKey}){
 const q=parseProjectionMetadataEdit(body,apply);
 const fingerprint=apply?digest(q):null;
 const receiptId=apply?'catalog-metadata-batch:'+digest([claims.sub,claims.iid,q.requestId]):null;
 return repository.transaction(async db=>{
  const actor=await repository.lockedSession(claims.sid,db);
  checkSession(actor,claims,repository.clock());
  if(!repository.r1||actor.product!=='MASTER'||!['OWNER','ADMIN'].includes(actor.role))
   fail('PUBLISH_DENIED',403);
  if(apply){
   if(typeof repository.assertCatalogProjectionWriter!=='function')fail('PROJECTION_WRITER_REQUIRED',403);
   await repository.assertCatalogProjectionWriter(db);
   const old=(await db.query('SELECT fingerprint,payload FROM p22_stage26.receipts WHERE key=$1',[receiptId])).rows[0];
   if(old){if(old.fingerprint!==fingerprint)fail('IDEMPOTENCY_CONFLICT',409);return old.payload;}
  }
  const row=(await db.query('SELECT version,payload FROM p22_stage26.heads WHERE scope=$1'+(apply?' FOR UPDATE':' FOR SHARE'),[q.scope])).rows[0];
  if(!row||Number(row.version)!==q.expectedCatalogRevision||row.payload.catalogRevision!==q.expectedCatalogRevision||
     row.payload.scope!==q.scope||row.payload.snapshotId!==q.expectedSnapshotId)fail('REVISION_CONFLICT',409);
  const head=row.payload,previous=await repository.catalogSnapshot(db,head);
  const prior=await repository.readCatalogProjectionCompanion(db,head);
  if((prior?.head.snapshotId??null)!==q.expectedProjectionId)fail('PROJECTION_BASE_CHANGED',409);
  const facts=await repository.catalogProjectionSources(db,previous,{cardModels:!prior});
  const covers=new Map();
  for(const binding of q.coverBindings){
   const descriptor=await repository.assertProjectionCoverBinding(db,actor,binding);
   covers.set(projectionRefKey(binding.ref),descriptor);
  }
  if(!prior){
   const history=(await db.query("SELECT 1 FROM p22_stage26.snapshots WHERE scope=$1 AND payload->>'schemaVersion'='2' LIMIT 1",[q.scope])).rows[0];
   if(history)fail('PROJECTION_COMPANION_REQUIRED',409);
  }
  const source=prior?projectionMetadataSource(previous,previous,facts,prior.snapshot,q,covers):
   qualifiedProjectionSource(previous,previous,facts,null,{cards:q.cards,coverBindings:q.coverBindings},q.categories,covers);
  // Preview binds the exact semantic edit, not a time-varying next HEAD.
  // Existing immutable companion is the authoritative category/card source.
  const preview={schemaVersion:2,scope:q.scope,baseSnapshotId:head.snapshotId,
   projectionId:prior?.head.snapshotId??null,categories:source.categories,cards:source.cards,
   coverFiles:source.coverFiles,coverBindings:q.coverBindings};
  const authority=[actor.uid,actor.iid,actor.roleVersion,actor.installationGeneration];
  const previewId=createHmac('sha256',previewKey).update('p22-projection-metadata-preview-v2:')
   .update(digest({authority,preview})).digest('hex');
  const snapshot={...previous,catalogRevision:head.catalogRevision+1,createdAt:new Date(repository.clock()*1000).toISOString()};
  const hash=digest(snapshot);
  const predicted={...head,catalogRevision:snapshot.catalogRevision,createdAt:snapshot.createdAt,snapshotHash:hash,snapshotId:'sha256-'+hash};
  const candidate=buildCatalogProjectionV2(predicted,snapshot,facts,source);
  await repository.assertProjectionRegisteredMedia(db,candidate.snapshot.files);
  await repository.assertProjectionPublicationPins(db,snapshot,head,prior?.head??null,facts,source);
  if(!apply)return {source:'authoritative-sql',previewId,preview};
  if(!matchesMetadataPreview(q.previewId,previewId))fail('METADATA_PREVIEW_CHANGED',409);
  const unchanged=!!prior&&digest({cards:source.cards,categories:source.categories,coverFiles:source.coverFiles})===
   digest({cards:prior.snapshot.nodes.map(n=>({ref:n.ref,card:n.card})),categories:prior.snapshot.categories,
    coverFiles:prior.snapshot.files.filter(f=>f.mime.startsWith('image/'))});
  const committed=unchanged?head:await repository.commitCatalogMutation(db,snapshot,head,{edit:q,verifiedCovers:covers});
  const result=unchanged?prior:await repository.readCatalogProjectionCompanion(db,committed);
  if(!result)fail('PROJECTION_COMPANION_REQUIRED',409);
  const receipt={source:'authoritative-sql',schemaVersion:2,receiptId,requestId:q.requestId,
   head:committed,projectionHead:result.head,coverBindings:q.coverBindings};
  await db.query('INSERT INTO p22_stage26.receipts VALUES($1,$2,$3)',[receiptId,fingerprint,receipt]);
  return receipt;
 });
}
