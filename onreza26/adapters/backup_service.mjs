import {createHash,randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,open,rm} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename,join} from 'node:path';
import archive from '../../experimental/backup22.cjs';
import {capturePostgres,restorePostgres,securityTables,productArchiveProfile,assertProductArchive} from './backup_postgres.mjs';
import {backupHash,emptyGroups} from './backup_storage.mjs';
import {driveChunkBytes} from './drive_binary.mjs';
import {digest,verifyCatalogProjectionRows,verifyCatalogProjectionSourceV2} from '../core/contracts.mjs';
import {catalogProjectionFacts,capsuleProjectionFacts,cascadeAffectedRoots} from '../core/capsule_models.mjs';
import {verifyCompletionReceiptRows,courseLineageHistory} from './admin_facts.mjs';
import {rebuildCascadeCourses} from './content_v2.mjs';
import {metadataProjection,metadataRevision,parseProjectionEditorial} from '../core/catalog_metadata.mjs';
import {blobFile,inspectMeta,exactPin,fields,same,descriptorValid,childCapability,childProjectionBinding} from '../core/capsule_meta_v2.mjs';
import {transferDescriptor,packageManifest,packageMediaReceiptKey,identifier,revisionId} from '../core/package_manifest.mjs';
import {checkSession,fail} from '../core/security.mjs';

const kind='p22-postgres-and-media-v1';
const r1Kind='p22-postgres-and-media-r1';
const chunkSize=16*driveChunkBytes;
const day=86400000;
const defaults={regular:7,verified:3,monthly:6,minimumPercent:10,windowHours:24};
const id=value=>typeof value==='string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(value) &&
 !Object.hasOwn(Object.prototype,value);
const sha=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
export const backupActions=new Set(['create','verify','restore-test','maintenance','tick','pin','retention-plan','list','ack','settings']);
const code=error=>/^[A-Z][A-Z_]{2,64}$/.test(error?.code??'') ? error.code : 'BACKUP_FAILED';

// SQL capture/restore already enforces its aggregate row/byte budget. These
// indexes reject ambiguous immutable primary identities during both create
// and independent archive verification; no row is rewritten or discarded.
function archiveUniqueIndex(rows,key,code) {
 const result=new Map();
 for(const row of rows){
  const k=key(row);
  if(result.has(k))fail(code,422);
  result.set(k,row);
 }
 return result;
}
const mediaKey=(contentId,revisionId)=>JSON.stringify([contentId,revisionId]);
export function mediaIndex(snapshot,{products=null}={}) {
 // Historical archive profile is verified before any dependency scan. Product
 // data without qualified historical/media producers cannot pass this gate.
 if(snapshot?.migrations||Object.keys(snapshot?.tables??{}).some(n=>n.startsWith('product_rating_')||n.startsWith('product_diary_')))
  assertProductArchive(snapshot,products,{historical:true});
 const index=new Map(),refs=new Map();
 for(const json of snapshot.tables.published_media??[]) {
  const row=JSON.parse(json);
  const object={sha256:row.sha256,byteLength:row.byte_length,mime:row.mime,driveId:row.drive_file_id};
  if(!sha(object.sha256)||!transferDescriptor(object)||!/^[A-Za-z0-9_-]{1,180}$/.test(object.driveId??'')) fail('BACKUP_MEDIA_DESCRIPTOR',422);
  const existing=index.get(object.sha256);
  if(existing && (existing.byteLength!==object.byteLength||existing.mime!==object.mime)) fail('BACKUP_MEDIA_CONFLICT',422);
  index.set(object.sha256,existing??object);
  const key=mediaKey(row.content_id,row.revision_id);
  if(refs.has(key))fail('BACKUP_MEDIA_REFERENCE_CONFLICT',422);
  refs.set(key,object);
 }
 const v2Key=row=>JSON.stringify([row.scope,row.content_id,row.revision_id]);
 const metas=archiveUniqueIndex((snapshot.tables.v2_meta??[]).map(JSON.parse),v2Key,'BACKUP_V2_META_CONFLICT');
 const blobs=archiveUniqueIndex((snapshot.tables.v2_blobs??[]).map(JSON.parse),
  row=>row.sha256,'BACKUP_V2_BLOB_CONFLICT');
 const metaRefs=new Map();
 for (const row of (snapshot.tables.v2_blob_refs??[]).map(JSON.parse)) {
  const key=v2Key(row),media=blobs.get(row.sha256);
  if (!metas.has(key) || !media || media.scope!==row.scope || media.byte_length!==row.byte_length) {
   fail('BACKUP_V2_REF_MISSING',422);
  }
  if (!metaRefs.has(key)) metaRefs.set(key,[]);
  metaRefs.get(key).push({sha256:row.sha256,byteLength:row.byte_length,mime:media.mime});
 }
 for (const [key,row] of metas) {
  const files=(metaRefs.get(key)??[]).sort((a,b)=>a.sha256.localeCompare(b.sha256));
  if (digest(row.payload)!==row.sha256 || row.payload.closureHash!==row.closure_hash ||
      digest(files)!==digest(row.payload.files)) fail('BACKUP_V2_META_HASH',422);
  for (const file of files) {
   const alias=blobFile(file),stored=refs.get(mediaKey(alias.contentId,alias.revisionId));
   if (!stored || stored.sha256!==file.sha256 || stored.byteLength!==file.byteLength || stored.mime!==file.mime) {
    fail('BACKUP_V2_REF_MISSING',422);
   }
   index.set(file.sha256,stored);
  }
 }
 const snapshotRows=snapshot.tables.snapshots.map(JSON.parse);
 const snapshotIndex=archiveUniqueIndex(snapshotRows,row=>row.id,'BACKUP_CATALOG_CONFLICT');
 const receiptRows=(snapshot.tables.receipts??[]).map(JSON.parse);
 // Both product receipt namespaces and companions remain inside the full
 // snapshotDigest. This validates archived integrity, never live authority.
 // A valid pending origin alone is allowed and is not an accepted fact.
 verifyCompletionReceiptRows(receiptRows);
 const companionRows=new Map();
 for(const row of snapshotRows) {
  if(!sha(row.sha)||digest(row.payload)!==row.sha||row.id!=='sha256-'+row.sha)
   fail('BACKUP_CATALOG_HASH',422);
  if(typeof row.scope!=='string'||!row.scope||row.payload?.scope!==row.scope||
     ![1,2].includes(row.payload?.schemaVersion))fail('BACKUP_CATALOG_SCOPE',422);
  if(row.payload.schemaVersion===2){
   companionRows.set(row.id,row);continue;
  }
  for(const item of row.payload.items??[]) {
   if (item.capsuleV2) {
    const stored=metas.get(v2Key({scope:row.scope,content_id:item.contentId,revision_id:item.revisionId}));
    if (!stored || stored.sha256!==item.sha256 || stored.closure_hash!==item.capsuleV2.closureHash ||
        digest(stored.payload.roots)!==digest(item.capsuleV2.roots)) fail('BACKUP_V2_META_HASH',422);
   }
   if(item.mime===undefined) continue;
   const source=refs.get(mediaKey(item.contentId,item.revisionId));
   if(!source || item.sha256!==source.sha256 || item.byteLength!==source.byteLength || item.mime!==source.mime) {
    fail('BACKUP_MEDIA_REFERENCE_MISSING',422);
   }
  }
 }
 const seenCompanions=new Set(),seenKeys=new Set(),verifiedProjections=new Map();
 for(const receipt of receiptRows){
  if(!receipt.key.startsWith('catalog-projection-v2:'))continue;
  // Use the immutable historical base named by the receipt, never the
  // current heads table. Existing v1-only history needs no companion.
  const h=receipt.payload,baseRow=snapshotIndex.get(h?.baseSnapshotId),row=companionRows.get(h?.snapshotId);
  if(!baseRow||baseRow.payload.schemaVersion!==1||!row||seenCompanions.has(row.id)||seenKeys.has(receipt.key))
   fail('BACKUP_PROJECTION_ORPHAN',422);
  const baseHead={schemaVersion:1,scope:baseRow.scope,catalogRevision:baseRow.payload.catalogRevision,
   createdAt:baseRow.payload.createdAt,snapshotId:baseRow.id,snapshotHash:baseRow.sha};
  const result=verifyCatalogProjectionRows(baseHead,baseRow,receipt,row);
  const sourceMetas=new Map();
  for(const item of baseRow.payload.items){
   if(item.course)continue;
   const m=metas.get(v2Key({scope:baseRow.scope,content_id:item.contentId,revision_id:item.revisionId}));
   if(!m||m.sha256!==item.sha256||m.closure_hash!==item.capsuleV2?.closureHash)
    fail('BACKUP_PROJECTION_META',422);
   const p=m.payload,verified=inspectMeta(baseRow.scope,item.contentId,{title:p.title,manifest:p.manifest,files:p.files});
   if(digest(verified.payload)!==digest(p)||verified.pin.revisionId!==item.revisionId||
      verified.pin.sha256!==item.sha256)fail('BACKUP_PROJECTION_META',422);
   sourceMetas.set(item.contentId,p);
  }
  verifyCatalogProjectionSourceV2(result.snapshot,catalogProjectionFacts(baseRow.payload,sourceMetas));
  for(const f of result.snapshot.files){
   const registered=index.get(f.sha256);
   if(!registered||registered.byteLength!==f.byteLength||registered.mime!==f.mime)
    fail('BACKUP_PROJECTION_MEDIA_MISSING',422);
  }
  verifiedProjections.set(row.id,{...result,baseHead,base:baseRow.payload});
  seenKeys.add(receipt.key);seenCompanions.add(row.id);
 }
 if(seenCompanions.size!==companionRows.size)fail('BACKUP_PROJECTION_ORPHAN',422);
 verifyFinalArchive(snapshot,{snapshotRows,snapshotIndex,receiptRows,verifiedProjections,metas,refs,index,v2Key});
 return [...index.values()].sort((a,b)=>a.sha256.localeCompare(b.sha256));
}

// FINAL-ARC 01–22. Historical integrity only: no HEAD lookup, current grants,
// clock, provider calls, plan expiry, or restored authority. Referenced rows
// are mandatory for a verified archive; this does not implement a cleanup job.
function verifyFinalArchive(snapshot,{snapshotRows,snapshotIndex,receiptRows,verifiedProjections,metas,refs,index,v2Key}){
 const bad=code=>fail(code,422);
 const rows=name=>(snapshot.tables[name]??[]).map(JSON.parse);
 const receipts=archiveUniqueIndex(receiptRows,r=>r.key,'BACKUP_RECEIPT_CONFLICT');
 const tupleKey=r=>JSON.stringify([r.uid,r.iid,r.operation_id]);
 const admissions=archiveUniqueIndex(rows('package_admissions'),tupleKey,'BACKUP_ADMISSION_CONFLICT');
 const plans=archiveUniqueIndex(rows('v2_plans'),tupleKey,'BACKUP_PLAN_CONFLICT');
 const iam=archiveUniqueIndex(rows('iam_download_bindings'),tupleKey,'BACKUP_CHILD_IAM_CONFLICT');
 const operationKey=(op,hash)=>JSON.stringify([op,hash]);
 const planByHash=new Map(),packetByReceipt=new Map();
 const positive=v=>Number.isSafeInteger(Number(v))&&Number(v)>0&&v!==null&&v!=='';
 const historicalHead=r=>({schemaVersion:1,scope:r.scope,catalogRevision:r.payload.catalogRevision,
   createdAt:r.payload.createdAt,snapshotId:r.id,snapshotHash:r.sha});
 const registered=(file,alias=null)=>{
  const stored=alias?refs.get(mediaKey(alias.contentId,alias.revisionId)):index.get(file.sha256);
  if(!stored||stored.sha256!==file.sha256||stored.byteLength!==file.byteLength||stored.mime!==file.mime)
   bad('BACKUP_ARCHIVE_MEDIA_REQUIRED');
 };
 const metaFor=(scope,pin)=>{
  if(!exactPin(pin))bad('BACKUP_ARCHIVE_META_REQUIRED');
  const r=metas.get(v2Key({scope,content_id:pin.contentId,revision_id:pin.revisionId}));
  if(!r||r.sha256!==pin.sha256||r.closure_hash!==pin.closureHash)bad('BACKUP_ARCHIVE_META_REQUIRED');
  const m=r.payload,verified=inspectMeta(scope,pin.contentId,{title:m.title,manifest:m.manifest,files:m.files});
  if(!same(verified.pin,pin)||!same(verified.payload,m))bad('BACKUP_ARCHIVE_META_REQUIRED');
  return m;
 };
 const pinOf=i=>({contentId:i.contentId,revisionId:i.revisionId,sha256:i.sha256,closureHash:i.capsuleV2?.closureHash});
 const baseFor=h=>{
  const r=snapshotIndex.get(h?.snapshotId);
  if(!r||r.payload.schemaVersion!==1||!same(historicalHead(r),h))bad('BACKUP_ARCHIVE_HEAD');
  return r;
 };
 const companionFor=(h,p)=>{
  const base=baseFor(h),v=verifiedProjections.get(p?.snapshotId);
  if(!v||!same(v.head,p)||!same(v.baseHead,h)||v.base.scope!==base.scope)
   bad('BACKUP_ARCHIVE_COMPANION');
  return v;
 };
 const verifyPacket=(packet,receiptId=null,expected=null)=>{
  const m=packet?.manifest;
  if(!packet||!identifier(packet.uid)||!identifier(packet.iid)||!identifier(packet.operation_id)||
     !m||m.operationId!==packet.operation_id||m.direction!==packet.direction||
     m.manifestHash!==packet.manifest_hash||packageManifest(m).fingerprint!==packet.fingerprint||
     (expected!==null&&!same(expected,m)))bad('BACKUP_ARCHIVE_ADMISSION');
  if(receiptId!==null){
   const key=packageMediaReceiptKey({uid:packet.uid,iid:packet.iid},packet.operation_id);
   const receipt=receipts.get(key);
   if(receiptId!==key||!receipt||receipt.fingerprint!==m.manifestHash||
     !same(receipt.payload,{receiptId:key,operationId:m.operationId,manifestHash:m.manifestHash,
      direction:m.direction,files:m.manifest.files.length,verified:true}))bad('BACKUP_ARCHIVE_TRANSFER');
  }
  return m;
 };
 for(const a of admissions.values()){
  const key=packageMediaReceiptKey({uid:a.uid,iid:a.iid},a.operation_id);
  if(packetByReceipt.has(key))bad('BACKUP_ADMISSION_CONFLICT');
  packetByReceipt.set(key,a);
 }
 for(const r of plans.values()){
  const k=operationKey(r.operation_id,r.plan_hash);
  if(planByHash.has(k))bad('BACKUP_PLAN_CONFLICT');
  planByHash.set(k,r);
 }
 // A-ARC: editorial fields only, never infer server-derived provenance,
 // duration or visibility from the client. Cover upload is historical proof.
 function coversFor(bindings,projection){
  if(!Array.isArray(bindings)||bindings.length>4096)bad('BACKUP_EDITORIAL_COVERS');
  const seen=new Set(),nodes=new Map(projection.snapshot.nodes.map(n=>[digest(n.ref),n]));
  for(const b of bindings){
   if(!fields(b,'ref','source','operationId','receiptId')||
      !fields(b.source,'contentId','revisionId','sha256','byteLength','mime')||
      !identifier(b.source.contentId)||!identifier(b.source.revisionId)||!sha(b.source.sha256)||
      !transferDescriptor(b.source)||!b.source.mime.startsWith('image/')||
      !identifier(b.operationId)||b.operationId.startsWith('p22-v2-')||
      !/^package-media:[a-f0-9]{64}$/.test(b.receiptId??''))bad('BACKUP_EDITORIAL_COVERS');
   const k=digest(b.ref),n=nodes.get(k),f=b.source;
   if(seen.has(k)||!n||!same(n.ref,b.ref)||n.card.coverSha256!==f.sha256||
      !projection.snapshot.files.some(x=>same(x,{sha256:f.sha256,byteLength:f.byteLength,mime:f.mime})))
    bad('BACKUP_EDITORIAL_COVERS');
   seen.add(k);
   registered(f,f);
   const a=packetByReceipt.get(b.receiptId),m=verifyPacket(a,b.receiptId);
   if(m.direction!=='upload'||m.operationId!==b.operationId||!m.manifest.files.some(x=>same(x,f)))
    bad('BACKUP_EDITORIAL_COVERS');
  }
 }
 function editorialFor(value,projection){
  if(!fields(value,'expectedProjectionId','editorial')||!revisionId(value.expectedProjectionId))
   bad('BACKUP_EDITORIAL_PROVENANCE');
  const prior=verifiedProjections.get(value.expectedProjectionId);
  if(!prior||prior.head.scope!==projection.head.scope||
     (prior.head.catalogRevision!==projection.head.catalogRevision-1&&
      prior.head.snapshotId!==projection.head.snapshotId))bad('BACKUP_EDITORIAL_BASE');
  const editorial=parseProjectionEditorial(value.editorial);
  if(prior.head.snapshotId===projection.head.snapshotId&&(editorial.cards.length||editorial.coverBindings.length))
   bad('BACKUP_EDITORIAL_PROVENANCE');
  const nodes=new Map(projection.snapshot.nodes.map(n=>[digest(n.ref),n]));
  for(const entry of editorial.cards){
   const n=nodes.get(digest(entry.ref));
   if(!n||!same(n.ref,entry.ref)||Object.entries(entry.card).some(([k,v])=>!same(n.card[k],v)))
    bad('BACKUP_EDITORIAL_CARD');
  }
  coversFor(editorial.coverBindings,projection);
  return prior;
 }
 function historicalPlan(r,direction){
  const p=r?.payload;
  if(!r||!p||!identifier(r.uid)||!identifier(r.iid)||!identifier(r.operation_id)||
    !sha(r.fingerprint)||!sha(r.plan_hash)||digest(p)!==r.plan_hash||
    p.operationId!==r.operation_id||!r.operation_id.startsWith('p22-v2-')||
    p.direction!==direction||p.scope!=='client:public'||!revisionId(p.snapshotId)||
    !Array.isArray(p.actor)||p.actor.length!==4||p.actor[0]!==r.uid||p.actor[1]!==r.iid||
    !positive(p.actor[2])||!positive(p.actor[3])||
    !same(p.actor[2],Number(r.role_version))||!same(p.actor[3],Number(r.installation_generation))||
    !Number.isSafeInteger(p.expiresAt)||p.expiresAt<0||!exactPin(p.pin)||
    !Array.isArray(p.missing)||!Array.isArray(p.reused))
   bad('BACKUP_ARCHIVE_PLAN');
  const m=metaFor(p.scope,p.pin);
  if(!same(m,p.meta))bad('BACKUP_ARCHIVE_PLAN_META');
  const files=p.child?p.child.files:m.files;
  if(!Array.isArray(files)||files.some(f=>!descriptorValid(f))||
    !same([...p.missing,...p.reused].toSorted((a,b)=>a.sha256.localeCompare(b.sha256)),files)||
    p.missing.some(f=>!descriptorValid(f))||p.reused.some(f=>!descriptorValid(f)))
   bad('BACKUP_ARCHIVE_PLAN_FILES');
  if(!p.locators||!fields(p.locators,...(direction==='download'?files.map(f=>f.sha256):[]))||
    Object.values(p.locators).some(x=>typeof x!=='string'||!/^[A-Za-z0-9_-]{1,180}$/.test(x)))
   bad('BACKUP_ARCHIVE_PLAN_LOCATORS');
  // Historical locators are not current grants; check retained exact bytes
  // through registered aliases, not equality with today's provider locator.
  for(const f of files)registered(f,blobFile(f));
  const packet=admissions.get(tupleKey(r));
  const manifest={schemaVersion:1,...(direction==='download'?{root:{contentId:p.pin.contentId,
    revisionId:p.pin.revisionId,sha256:p.pin.sha256}}:{}),files:p.missing.map(blobFile)};
  const transfer=p.missing.length?{operationId:p.operationId,direction,
   ...(direction==='download'?{snapshotId:p.snapshotId}:{}),manifestHash:digest(manifest),manifest}:null;
  if(!same(transfer,p.transfer)||!!packet!==!!transfer)bad('BACKUP_ARCHIVE_PLAN_TRANSFER');
  if(packet){
   if(Number(packet.role_version)!==p.actor[2]||Number(packet.installation_generation)!==p.actor[3])
    bad('BACKUP_ARCHIVE_PLAN_ACTOR');
   verifyPacket(packet,null,transfer);
  }
  return {p,packet,transferReceiptId:packet?packageMediaReceiptKey({uid:r.uid,iid:r.iid},r.operation_id):null};
 }
 // B-ARC-08–11: use the contract's retained-plan alternative. Full actor,
 // plan hash and exact prepare receipt survive independent of active IAM.
 function cascadeFor(r,projection,prior){
  const x=r.payload,c=x.cascade;
  if(!fields(c,'baseHead','affected')||!sha(x.cascadeHash)||!prior||
     !same(c.baseHead,prior.baseHead)||projection.head.catalogRevision!==prior.head.catalogRevision+1||
     !Array.isArray(c.affected)||!c.affected.length)bad('BACKUP_CASCADE_BASE');
  const saved=planByHash.get(operationKey(x.operationId,x.planHash));
  const {p,packet,transferReceiptId}=historicalPlan(saved,'upload');
  if(p.child||p.course!==null||p.snapshotId!==prior.baseHead.snapshotId||
     !same(p.pin,x.pin)||!same(p.projectionEditorial,x.projectionEditorial)||
     x.transferReceiptId!==transferReceiptId)bad('BACKUP_CASCADE_PLAN');
  if(packet)verifyPacket(packet,transferReceiptId,p.transfer);
  const prepareKey='v2-prepare:'+digest([p.actor,p.operationId]);
  const prepare=receipts.get(prepareKey);
  const prepareBody={scope:p.scope,operationId:p.operationId,planHash:x.planHash,transferReceiptId};
  if(!prepare||prepare.fingerprint!==digest(prepareBody)||
     !same(prepare.payload,{source:'authoritative-sql',status:'VERIFIED',receiptId:prepareKey,
      operationId:p.operationId,planHash:x.planHash,pin:p.pin,transferReceiptId}))
   bad('BACKUP_CASCADE_PREPARE');
  const old=prior.base.items.find(i=>i.contentId===p.pin.contentId);
  const next=projection.base.items.find(i=>i.contentId===p.pin.contentId);
  if(!old?.capsuleV2||!next?.capsuleV2||!same(pinOf(next),p.pin))bad('BACKUP_CASCADE_ROOT');
  const before=metaFor(p.scope,pinOf(old));
  const affected=cascadeAffectedRoots(prior.snapshot,p.pin.contentId,
   capsuleProjectionFacts(before.manifest,before.files),capsuleProjectionFacts(p.meta.manifest,p.meta.files));
  const {metadataRevisionId,...rest}=metadataProjection(old);
  const replacement={contentId:p.pin.contentId,revisionId:p.pin.revisionId,sha256:p.pin.sha256,
   title:p.meta.title,dependencies:[],capsuleV2:{closureHash:p.pin.closureHash,roots:p.meta.roots}};
  if(metadataRevisionId!==undefined)Object.assign(replacement,rest,
   {metadataRevisionId:metadataRevision(p.scope,replacement,rest)});
  const rebuilt=rebuildCascadeCourses(prior.base,old,replacement,affected,projection.head.catalogRevision);
  if(!same(rebuilt.items,projection.base.items))bad('BACKUP_CASCADE_RECONSTRUCTION');
  const actual=affected.map(i=>{
   const target=projection.snapshot.items.find(n=>n.contentId===i.contentId);
   if(!target)bad('BACKUP_CASCADE_AFFECTED');
   if(i.node.type==='course'){
    const a=prior.snapshot.nodes.find(n=>same(n.ref,i.node)),b=projection.snapshot.nodes.find(n=>same(n.ref,target.node));
    if(!a||!b||!same(a.card,b.card))bad('BACKUP_CASCADE_COURSE_CARD');
   }
   return {type:i.node.type,logicalId:i.node.logicalId,oldPin:i.node,newPin:target.node};
  });
  if(!same(actual,c.affected))bad('BACKUP_CASCADE_AFFECTED');
  const preview={source:'authoritative-sql',baseHead:c.baseHead,replacementPin:p.pin,affected:actual};
  const s=projection.snapshot;
  if(digest({preview,planHash:x.planHash,actor:p.actor,projectionId:prior.head.snapshotId,
   items:projection.base.items,nodes:s.nodes,files:s.files,categories:s.categories,
   vitrineConfig:s.vitrineConfig,configRevision:s.configRevision})!==x.cascadeHash)
   bad('BACKUP_CASCADE_HASH');
 }
 for(const r of receiptRows){
  const x=r.payload;
  // A v2-only field is itself a discriminator. Removing/corrupting the
  // version marker must not turn a projection receipt into legacy history.
  const metadata=r.key.startsWith('catalog-metadata-batch:')&&
   (x?.schemaVersion===2||Object.hasOwn(x??{},'projectionHead')||Object.hasOwn(x??{},'coverBindings'));
  if(metadata&&(!fields(x,'source','schemaVersion','receiptId','requestId','head','projectionHead','coverBindings')||
    x.schemaVersion!==2))bad('BACKUP_EDITORIAL_RECEIPT');
  const publication=r.key.startsWith('v2-publish:')||r.key.startsWith('course-publication-v2:');
  const enriched=publication&&(Object.hasOwn(x??{},'projectionHead')||
   Object.hasOwn(x??{},'projectionEditorial')||Object.hasOwn(x??{},'cascadeHash')||Object.hasOwn(x??{},'cascade'));
  if(!metadata&&!enriched)continue; // old v1/v2 receipts remain compatible
  if(!sha(r.fingerprint)||x.receiptId!==r.key||x.source!=='authoritative-sql')bad('BACKUP_EDITORIAL_RECEIPT');
  const v=companionFor(x.head,x.projectionHead);
  if(metadata){
   if(!identifier(x.requestId))bad('BACKUP_EDITORIAL_RECEIPT');
   coversFor(x.coverBindings,v);
  }else{
   const prior=editorialFor(x.projectionEditorial,v);
   if(r.key.startsWith('v2-publish:')){
    const i=v.base.items.find(i=>i.contentId===x.pin?.contentId);
    if(x.status!=='PUBLISHED'||!i?.capsuleV2||!same(pinOf(i),x.pin)||!sha(x.planHash)||
       !identifier(x.operationId))bad('BACKUP_EDITORIAL_RECEIPT');
    metaFor(v.base.scope,x.pin);
   }else{
    const i=v.base.items.find(i=>i.contentId===x.courseId);
    if(i?.course?.schemaVersion!==2||i.revisionId!==x.courseRevisionId)bad('BACKUP_EDITORIAL_RECEIPT');
   }
   if(Object.hasOwn(x,'cascadeHash')||Object.hasOwn(x,'cascade')){
    if(!r.key.startsWith('v2-publish:'))bad('BACKUP_CASCADE_RECEIPT');
    cascadeFor(r,v,prior);
   }
  }
 }
 // V1-ARC: validate existing lineage, never create it. A scope may grow
 // beyond the online 512-revision limit; older valid receipts remain valid.
 const histories=new Map();
 for(const r of snapshotRows.filter(r=>r.payload.schemaVersion===1)){
  if(!histories.has(r.scope))histories.set(r.scope,[]);
  histories.get(r.scope).push(r);
 }
 for(const h of histories.values())h.sort((a,b)=>a.payload.catalogRevision-b.payload.catalogRevision);
 const checkedLineages=new Set();
 function verifyLineage(r){
  if(checkedLineages.has(r.key))return;
  const p=r.payload;
  if(!fields(p,'schemaVersion','scope','courseId','courseRevisionId','baseSnapshotId','courseSha256',
    'previousCourseRevisionId','previousLineageRef','programs')||p.schemaVersion!==1||
    !identifier(p.courseId)||!sha(p.courseRevisionId)||!sha(p.courseSha256)||!revisionId(p.baseSnapshotId)||
    !Array.isArray(p.programs)||!p.programs.length||p.programs.length>200||
    r.key!=='course-lineage-v1:'+digest([p.scope,p.courseId,p.courseRevisionId])||
    r.fingerprint!==digest(p))bad('BACKUP_LINEAGE_RECEIPT');
  const first=snapshotIndex.get(p.baseSnapshotId),h=histories.get(p.scope)??[];
  if(!first||first.scope!==p.scope||first.payload.schemaVersion!==1)bad('BACKUP_LINEAGE_SNAPSHOT');
  const prefix=h.filter(x=>x.payload.catalogRevision<=first.payload.catalogRevision);
  // The actual producer never creates a receipt past this limit. A later
  // oversized scope does not invalidate receipts from an admissible prefix.
  const bytes=prefix.reduce((n,x)=>n+Buffer.byteLength(JSON.stringify(x.payload)),0);
  if(prefix.length>512||bytes>32*1024*1024)bad('BACKUP_LINEAGE_RECEIPT_UNPROVEN');
  const chain=courseLineageHistory(prefix,historicalHead(first),p.courseId);
  if(!chain?.length||!same(chain.at(-1),p))bad('BACKUP_LINEAGE_HISTORY');
  for(const q of chain){
   const key='course-lineage-v1:'+digest([q.scope,q.courseId,q.courseRevisionId]),saved=receipts.get(key);
   if(!saved||saved.fingerprint!==digest(q)||!same(saved.payload,q))bad('BACKUP_LINEAGE_LINK');
   checkedLineages.add(key);
  }
 }
 for(const r of receiptRows)if(r.key.startsWith('course-lineage-v1:'))verifyLineage(r);

 // V3-ARC: complete internal plan, not the external child view. Reproduce
 // exact mappings from historical projections and META. Do not query IAM.
 const childPlans=new Map(),expectedChildReceipts=new Map();
 for(const r of plans.values()){
  const raw=r.payload;
  if(raw?.capability!==childCapability&&!Object.hasOwn(raw??{},'child')&&!Object.hasOwn(raw??{},'denyBinding'))continue;
  const {p,packet,transferReceiptId}=historicalPlan(r,'download');
  if(!fields(p,'capability','operationId','direction','scope','snapshotId','projectionId','actor',
     'expiresAt','pin','meta','course','child','denyBinding','missing','reused','transfer','locators')||
     p.capability!==childCapability||p.course!==null||
     !fields(p.child,'schemaVersion','parentPin','node','subgraphHash','files','manifest')||
     p.child.schemaVersion!==1||!same(p.child.parentPin,p.pin))bad('BACKUP_CHILD_PLAN');
  const historical=verifiedProjections.get(p.projectionId);
  if(!historical||historical.baseHead.snapshotId!==p.snapshotId||historical.head.scope!==p.scope)
   bad('BACKUP_CHILD_PROJECTION');
  const rebuilt=childProjectionBinding(historical.baseHead,historical.base,historical,p.meta,{
   scope:p.scope,snapshotId:p.snapshotId,projectionId:p.projectionId,parentPin:p.pin,
   node:p.child.node,subgraphHash:p.child.subgraphHash});
  if(!same(rebuilt.child,p.child)||!same(rebuilt.denyBinding,p.denyBinding))bad('BACKUP_CHILD_DENY_BINDING');
  const binding=iam.get(tupleKey(r));
  if(!binding||binding.plan_operation_id!==r.operation_id||binding.plan_hash!==r.plan_hash||
     binding.snapshot_id!==p.snapshotId||binding.package_operation_id!==(packet?r.operation_id:null)||
     binding.manifest_hash!==(packet?p.transfer.manifestHash:null)||
     Number(binding.installation_generation)!==p.actor[3]||
     !['trust_revision','user_generation','installation_generation','key_version'].every(k=>positive(binding[k]))||
     !Number.isSafeInteger(Number(binding.admitted_at))||Number(binding.admitted_at)<0)
   bad('BACKUP_CHILD_IAM_BINDING');
  const key='v2-child-install:'+digest([[r.uid,r.iid,p.actor[3]],p.operationId]);
  const k=operationKey(p.operationId,r.plan_hash);
  childPlans.set(k,true);expectedChildReceipts.set(key,{p,r,packet,transferReceiptId});
 }
 for(const r of receiptRows){
  const x=r.payload;
  if(r.key.startsWith('v2-child-install:')||x?.status==='CHILD_INSTALLED'){
   const evidence=expectedChildReceipts.get(r.key);
   if(!evidence)bad('BACKUP_CHILD_RECEIPT_ORPHAN');
   const {p,r:plan,packet,transferReceiptId}=evidence,ch=p.child;
   if(packet)verifyPacket(packet,transferReceiptId,p.transfer);
   const wanted={source:'authoritative-sql',status:'CHILD_INSTALLED',receiptId:r.key,
    operationId:p.operationId,planHash:plan.plan_hash,parentPin:p.pin,node:ch.node,
    subgraphHash:ch.subgraphHash,transferReceiptId,localEvidence:'client-reported-atomic-commit'};
   const body={scope:p.scope,operationId:p.operationId,planHash:plan.plan_hash,transferReceiptId,
    localCommit:{parentPin:p.pin,node:ch.node,subgraphHash:ch.subgraphHash,files:ch.files,atomicCommit:true}};
   if(!same(x,wanted)||r.fingerprint!==digest(body))bad('BACKUP_CHILD_RECEIPT');
  }else if(r.key.startsWith('v2-install:')||r.key.startsWith('v2-course-installed:')||
    r.key.startsWith('completion-origin:')){
   if(childPlans.has(operationKey(x?.operationId,x?.planHash))||
      (typeof x?.installReceiptId==='string'&&x.installReceiptId.startsWith('v2-child-install:')))
    bad('BACKUP_CHILD_PARENT_PROMOTION');
  }
 }
}

function safetyBudget(value,now,{minimumPercent=10,windowHours=24}={}) {
 if(value?.verified!==true || value.capacityOk!==true ||
    !['observed','measured'].includes(value.source) ||
    !Number.isSafeInteger(value.asOf) || value.asOf>now || now-value.asOf>3600000 ||
    !Number.isSafeInteger(value.periodEnd) || value.periodEnd<now ||
    value.periodEnd-now>windowHours*3600000) return 'skip';
 if(value.remainingPercent>=minimumPercent && value.restoreAffordable===true) return 'restore-test';
 return value.verifyAffordable===true?'verify':'skip';
}

export function retentionPlan(records,pins,now,policy={regular:7,verified:3,monthly:6}) {
 if(Object.values(policy).some(n=>!Number.isSafeInteger(n)||n<0||n>120) ||
    !['regular','verified','monthly'].every(key=>Object.hasOwn(policy,key))) fail('BACKUP_RETENTION_POLICY',422);
 const recent=records.toSorted((a,b)=>b.createdAt-a.createdAt || a.backupId.localeCompare(b.backupId));
 const successful=recent.filter(row=>row.integrity?.status==='PASS');
 const tested=successful.filter(row=>row.restore?.status==='PASS');
 const keep=new Set([
  ...successful.slice(0,Math.max(1,policy.regular)).map(row=>row.backupId),
  ...tested.slice(0,Math.max(1,policy.verified)).map(row=>row.backupId),
  ...recent.filter(row=>pins[row.backupId]||row.integrity?.status!=='PASS'||row.restore?.status==='FAIL'||row.active)
   .map(row=>row.backupId),
 ]);
 const date=new Date(now);
 for(let i=0;i<policy.monthly;i++) {
  const month=new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth()-i,1)).toISOString().slice(0,7);
  const best=tested.find(row=>new Date(row.createdAt).toISOString().startsWith(month));
  if(best) keep.add(best.backupId);
 }
 return {protected:[...keep].sort(),candidates:recent.filter(row=>!keep.has(row.backupId)).map(row=>row.backupId)};
}

export class BackupService {
 constructor({repository,storage,ledger,key,mediaStore,clock=Date.now,budget=async()=>null,criticalIntervalMs=15*60000,r1=null,products=null}) {
  if(!Buffer.isBuffer(key)||key.length!==32||!storage?.privateVerified||key.equals(ledger.key)||
     !Number.isSafeInteger(criticalIntervalMs)||criticalIntervalMs<0) fail('BACKUP_CONFIG_REQUIRED');
  if(r1!==null&&(r1.mode!=='CONTROLLED'||!id(r1.scope)||!id(r1.epoch)||
    !Array.isArray(r1.ownerSubjects)||!r1.ownerSubjects.length||
    [r1.authorize,r1.publishArchive,r1.verifyArchive].some(f=>typeof f!=='function')))fail('BACKUP_R1_CONTROL_REQUIRED',422);
  const selected=productArchiveProfile(products);
  if(selected.length&&!r1)fail('BACKUP_PRODUCT_R1_REQUIRED',422);
  const productFlags=Object.freeze({productRatings:selected.some(m=>m.id==='013'),productDiary:selected.some(m=>m.id==='014')});
  Object.assign(this,{repository,storage,ledger,key,mediaStore,clock,budget,criticalIntervalMs,r1,products:productFlags,
   kind:r1?r1Kind:kind});
 }

 // Prevent accidental reuse of the legacy ledger as the R1 authority.
 // No ledger conversion, cleanup or real resource provisioning is performed.
 async #run(action) {
  return this.ledger.run(async(state,save,staging)=>{
   if(this.r1){
    const profile={kind:r1Kind,scope:this.r1.scope,epoch:this.r1.epoch};
    if(state.profile===undefined){
     if(Object.keys(state.records).length||Object.keys(state.blobs).length||
        state.events.length||Object.keys(state.commands).length||Object.keys(state.pins).length||
        Object.keys(state.pendingUploads??{}).length||Object.keys(state.objects??{}).length||
        state.last!==undefined||state.historyKnown)fail('BACKUP_R1_LEDGER_PROFILE',409);
     state.profile=profile;
    }else if(digest(state.profile)!==digest(profile))fail('BACKUP_R1_LEDGER_PROFILE',409);
   }else if(state.profile!==undefined)fail('BACKUP_R1_LEDGER_PROFILE',409);
   return action(state,save,staging);
  });
 }

 async #authority(claims,db) {
  if(this.r1){
   const actor=await this.r1.authorize(claims,db);
   if(actor?.product!=='MASTER'||!['OWNER','ADMIN'].includes(actor.role)||
      actor.uid!==claims.sub||actor.iid!==claims.iid)fail('BACKUP_DENIED',403);
   return actor;
  }
  const actor=await this.repository.session(claims.sid,db);
  checkSession(actor,claims,this.repository.clock());
  if(!['OWNER','ADMIN'].includes(actor.role)) fail('BACKUP_DENIED',403);
  return actor;
 }

 #event(state,event) {
  const entry={eventId:randomUUID(),at:this.clock(),scope:this.kind,...event};
  state.events.push(entry);
  return entry;
 }

 async #write(bundle,state,save,staging) {
  state.objects??={};
  state.pendingUploads??={};
  const slot=bundle.manifestHash;
  if(state.objects[slot]) {
   await this.#open(state.objects[slot]);
   return state.objects[slot];
  }
  let pending=state.pendingUploads[slot];
  if(!pending) {
   const bytes=archive.encrypt(bundle,this.key);
   if(bytes.length>64*1024*1024) fail('BACKUP_OBJECT_LIMIT',422);
   const id=await this.storage.reserve();
   await staging.write(slot,bytes);
   pending={id,sha256:backupHash(bytes),bytes:bytes.length};
   state.pendingUploads[slot]=pending;
   await save();
  }
  const bytes=await staging.read(slot);
  if(bytes.length!==pending.bytes || backupHash(bytes)!==pending.sha256) fail('BACKUP_STAGING_HASH',422);
  const receipt=await archive.verifiedPrivateBackup(bundle,this.key,this.storage,{sealedBytes:bytes,objectId:pending.id});
  if(receipt.id!==pending.id) fail('BACKUP_UPLOAD_ID_MISMATCH');
  state.objects[slot]=receipt;
  delete state.pendingUploads[slot];
  await save();
  await staging.discard(slot);
  return receipt;
 }

 async #open(reference) {
  const bytes=await this.storage.read(reference);
  if(bytes.length!==reference.bytes || backupHash(bytes)!==reference.sha256) fail('BACKUP_READBACK_MISMATCH',422);
  const object=archive.decrypt(bytes,this.key);
  if(object.manifestHash!==reference.manifestHash) fail('BACKUP_MANIFEST_MISMATCH',422);
  return object;
 }

 async #readMedia(media,write=async()=>{}) {
  const hash=createHash('sha256');
  let length=0;
  if(!Array.isArray(media.parts)||media.parts.length!==Math.ceil(media.byteLength/chunkSize)) fail('BACKUP_MEDIA_PARTS',422);
  for(const part of media.parts) {
   const object=await this.#open(part);
   const item=object.files[0];
   if(object.files.length!==1 || item.path!=='media/'+media.sha256+'/'+length ||
      item.bytes!==Math.min(chunkSize,media.byteLength-length)) fail('BACKUP_MEDIA_PARTS',422);
   const bytes=Buffer.from(item.base64,'base64');
   hash.update(bytes);
   await write(bytes);
   length+=bytes.length;
  }
  if(length!==media.byteLength || hash.digest('hex')!==media.sha256) fail('BACKUP_MEDIA_HASH',422);
 }

 async #copyMedia(source,state,save,staging) {
  if(!this.mediaStore) fail('BACKUP_MEDIA_PROVIDER_REQUIRED',503);
  const parts=[],hash=createHash('sha256');
  for(let offset=0;offset<source.byteLength;) {
   const start=offset, chunks=[];
   const end=Math.min(start+chunkSize,source.byteLength);
   while(offset<end) {
    const length=Math.min(driveChunkBytes,end-offset);
    const bytes=await this.mediaStore.readRange(source.driveId,source,offset,length);
    if(!Buffer.isBuffer(bytes)||bytes.length!==length) fail('BACKUP_MEDIA_LENGTH',422);
    chunks.push(bytes);
    hash.update(bytes);
    offset+=length;
   }
   const bundle=archive.pack(emptyGroups(),[{path:'media/'+source.sha256+'/'+start,bytes:Buffer.concat(chunks,end-start)}]);
   parts.push(await this.#write(bundle,state,save,staging));
  }
  if(hash.digest('hex')!==source.sha256) fail('BACKUP_MEDIA_HASH',422);
  return {sha256:source.sha256,byteLength:source.byteLength,mime:source.mime,parts};
 }

 async #create(claims,state,save,staging,automatic=false) {
  const snapshot=await capturePostgres(this.repository,db=>this.#authority(claims,db),{r1:this.r1,products:this.products});
  const sources=mediaIndex(snapshot,{products:this.products});
  const snapshotHash=digest(snapshot);
  const securityHash=this.r1?snapshot.securityDigest:digest(securityTables.map(name=>snapshot.tables[name]));
  const mediaHash=digest(sources.map(({sha256,byteLength,mime})=>({sha256,byteLength,mime})));
  const now=this.clock(), last=state.last??{}, backupId='backup-'+snapshotHash;
  if(automatic) {
   const critical=securityHash!==last.securityHash, media=mediaHash!==last.mediaHash, changed=last.id!==backupId;
   state.dirty={critical,media,database:changed,observedAt:now};
   await save();
   if(!changed || (!media && !(critical && now-(last.at??0)>=(state.policy?.criticalIntervalMs??this.criticalIntervalMs)) &&
       now-(last.at??0)<day)) return {status:changed?'DEFERRED':'UNCHANGED',dirty:state.dirty};
  }
  const existing=state.records[backupId];
  if(existing?.integrity?.status==='PASS') {
   await this.#verify(existing);
   await this.#authority(claims);
   state.last={id:backupId,securityHash,mediaHash,at:now};
   state.dirty={};
   return {status:'PASS',backupId,reused:true};
  }
  const missing=sources.filter(source=>!state.blobs[source.sha256]);
  const estimate=BigInt(Buffer.byteLength(JSON.stringify(snapshot)))*2n+
   missing.reduce((sum,source)=>sum+2n*BigInt(source.byteLength)+8192n*BigInt(Math.ceil(source.byteLength/chunkSize)),0n)+262144n;
  const free=await this.storage.capacity();
  if(free===null) fail('BACKUP_CAPACITY_UNKNOWN',409);
  if(BigInt(free)<estimate) fail('BACKUP_CAPACITY_INSUFFICIENT',409);
  const assets=[];
  for(const source of sources) {
   await this.#authority(claims);
   let asset=state.blobs[source.sha256];
   if(asset) {
    if(source.byteLength!==asset.byteLength || source.mime!==asset.mime) fail('BACKUP_MEDIA_CONFLICT',422);
    await this.#readMedia(asset);
   } else {
    asset=await this.#copyMedia(source,state,save,staging);
    state.blobs[source.sha256]=asset;
    await save();
   }
   assets.push(asset);
  }
  await this.#authority(claims);
  const reference=await this.#write(archive.pack({...emptyGroups(),
   database:snapshot,assets,config:{kind:this.kind,backupId,snapshotHash}},[]),state,save,staging);
  await this.#authority(claims);
  if(this.r1){
   // The existing encrypted object has already passed independent readback.
   // Publication is create-or-readback idempotent on backupId + reference.
   // A lost response must not be interpreted as acceptance.
   const proof=this.#archiveProof(snapshot,backupId,reference);
   if(await this.r1.publishArchive(proof)!==true||
      await this.r1.verifyArchive(proof)!==true)fail('BACKUP_R1_ARCHIVE_UNVERIFIED',503);
   await this.#authority(claims);
  }
  state.records[backupId]={backupId,createdAt:now,reference,schemas:snapshot.migrations.map(m=>m.id),
   blobs:assets.map(a=>a.sha256),integrity:{status:'PASS',at:this.clock()}};
  state.last={id:backupId,securityHash,mediaHash,at:now};
  state.dirty={};
  return {status:'PASS',backupId,manifestHash:reference.manifestHash,bytes:reference.bytes};
 }

 #archiveProof(snapshot,backupId,reference) {
  return {backupId,reference:{...reference},snapshotDigest:digest(snapshot),
   roleArchive:snapshot.roleArchive,securityDigest:snapshot.securityDigest};
 }

 async #verify(record) {
  const {groups,files}=await this.#open(record.reference);
  if(files.length || groups.config?.kind!==this.kind || groups.config.backupId!==record.backupId ||
     (this.r1&&(groups.database?.format!=='p22-postgres-r1'||
       groups.database.roleArchive?.scope!==this.r1.scope||groups.database.roleArchive?.epoch!==this.r1.epoch))||
     'backup-'+digest(groups.database)!==record.backupId) fail('BACKUP_SCOPE_MISMATCH',422);
  const expected=mediaIndex(groups.database,{products:this.products});
  if(!Array.isArray(groups.assets) || expected.length!==groups.assets.length ||
     JSON.stringify(expected.map(a=>a.sha256))!==JSON.stringify(record.blobs)) fail('BACKUP_MEDIA_CLOSURE',422);
  for(let i=0;i<expected.length;i++) {
   const asset=groups.assets[i], source=expected[i];
   if(asset.sha256!==source.sha256||asset.byteLength!==source.byteLength||asset.mime!==source.mime) fail('BACKUP_MEDIA_CLOSURE',422);
   await this.#readMedia(asset);
  }
  if(this.r1&&await this.r1.verifyArchive(this.#archiveProof(groups.database,record.backupId,record.reference))!==true)
   fail('BACKUP_R1_ARCHIVE_UNVERIFIED',503);
  return groups;
 }

 async #restoreDirectory(groups,root,record) {
  const {PGlite}=await import('@electric-sql/pglite');
  const db=new PGlite(join(root,'postgres'));
  try {
   const r1=this.r1?{...this.r1,verifyArchive:proof=>this.r1.verifyArchive({
    ...proof,backupId:record.backupId,reference:{...record.reference}})}:null;
   const sql=await restorePostgres(groups.database,db,{r1,products:this.products});
   const target=join(root,'media');
   await mkdir(target,{mode:0o700});
   for(const asset of groups.assets) {
    const path=join(target,asset.sha256);
    const file=await open(path,'wx',0o600);
    try {
     await this.#readMedia(asset,bytes=>file.writeFile(bytes));
     await file.sync();
    } finally { await file.close(); }
    const hash=createHash('sha256');
    for await(const bytes of createReadStream(path)) hash.update(bytes);
    if(hash.digest('hex')!==asset.sha256) fail('RESTORE_MEDIA_READBACK',422);
   }
   return {...sql,mediaVerified:groups.assets.length,target:'isolated-postgres'};
  } finally { await db.close(); }
 }

 async #testRestore(groups,record) {
  const root=await mkdtemp(join(tmpdir(),'p22-restore-'));
  try { return await this.#restoreDirectory(groups,root,record); }
  finally { await rm(root,{recursive:true,force:true}); }
 }

 // Operator-only. The target must not exist and is never connected to the public
 // P22 runtime. The archive is verified before creating the target directory.
 async prepareRecovery(backupId,target) {
  const targetRef=basename(target);
  if(!id(backupId)||!id(targetRef)) fail('BACKUP_NOT_FOUND',404);
  return this.#run(async(state,save)=>{
   const record=state.records[backupId];
   if(!record) fail('BACKUP_NOT_FOUND',404);
   const groups=await this.#verify(record);
   const event=this.#event(state,{action:'recovery-preparation',backupId,targetRef,status:'PENDING',trigger:'operator'});
   await save();
   try {
    await mkdir(target,{mode:0o700});
    event.evidence=await this.#restoreDirectory(groups,target,record);
    event.status='PASS';
   } catch(error) {
    event.status='FAIL';
    event.code=code(error);
    await save();
    throw error;
   }
   await save();
   return event;
  });
 }

 // Requires an external cutover receipt. This is an operator attestation in the
 // independent ledger, kept distinct from automated isolated tests.
 async recordRecovery({requestId,backupId,outcome,externalReceipt,targetRef,preparationId}) {
  if(this.r1&&outcome==='PASS')fail('BACKUP_R1_RECOVERY_RECONCILIATION_REQUIRED',409);
  if(![requestId,backupId,externalReceipt,targetRef].every(id) ||
     !['PASS','FAIL','UNKNOWN'].includes(outcome)) fail('RECOVERY_RECEIPT_INVALID',422);
  return this.#run(async(state,save)=>{
   if(!Object.hasOwn(state.records,backupId)) fail('BACKUP_NOT_FOUND',404);
   if(outcome==='PASS'&&!state.events.some(e=>e.action==='recovery-preparation'&&e.backupId===backupId&&e.eventId===preparationId&&e.targetRef===targetRef&&e.status==='PASS')) {
    fail('RECOVERY_PREPARATION_REQUIRED',409);
   }
   const fingerprint=digest([backupId,outcome,externalReceipt,targetRef,preparationId??null]);
   const previous=state.events.find(e=>e.action==='emergency-recovery'&&e.requestId===requestId);
   if(previous) {
    if(previous.fingerprint!==fingerprint) fail('BACKUP_REQUEST_CONFLICT',409);
    return previous;
   }
   const event=this.#event(state,{action:'emergency-recovery',requestId,backupId,status:outcome,externalReceipt,
    targetRef,preparationId:preparationId??null,fingerprint,trigger:'operator',verification:'operator-attested'});
   state.historyKnown=true;
   await save();
   return event;
  });
 }

 #view(state,actor) {
  const recoveries=state.events.filter(event=>event.action==='emergency-recovery');
  const lastRecovery=recoveries.at(-1);
  const pending=recoveries.filter(event=>!state.events.some(ack=>ack.action==='ack'&&ack.actor===actor.uid&&ack.ackFor===event.eventId));
  const records=Object.values(state.records);
  const items=records.map(({reference,blobs,...display})=>({...display,bytes:reference.bytes,manifestHash:reference.manifestHash,
   sources:blobs.length,pinned:state.pins[display.backupId]===true}));
  const order=items.toSorted((a,b)=>b.createdAt-a.createdAt);
  return {items,lastBackup:order[0]??null,lastIntegrity:order.filter(v=>v.integrity).sort((a,b)=>b.integrity.at-a.integrity.at)[0]?.integrity??null,
   lastRestoreTest:order.filter(v=>v.restore).sort((a,b)=>b.restore.at-a.restore.at)[0]?.restore??null,
   history:state.events.slice(-100),unseenRecoveryIds:pending.map(event=>event.eventId),recoveryAlert:pending.length>0,
   unacknowledgedRecovery:pending.slice(-100).map(({eventId,at,status})=>({eventId,at,status})),
   lastRecovery:lastRecovery??{status:state.historyKnown?'NOT_PERFORMED':'UNKNOWN'},
   dirty:state.dirty,policy:state.policy??{...defaults,criticalIntervalMs:this.criticalIntervalMs},
   adminObservations:{observedAt:new Date(this.clock()).toISOString(),metrics:this.#summary(state,actor)}};
 }

 #summary(state,actor) {
   const records=Object.values(state.records);
   const latest=(field,at)=>records.filter(record=>record[field]).reduce((last,record)=>
    !last||record[field][at]>last[field][at]?record:last,null);
   const current=records.reduce((last,record)=>!last||record.createdAt>last.createdAt?record:last,null);
   const integrity=latest('integrity','at'),restore=latest('restore','at');
   const recovery=state.events.findLast(event=>event.action==='emergency-recovery');
   const acknowledged=new Set(state.events.filter(event=>event.action==='ack'&&event.actor===actor.uid).map(event=>event.ackFor));
   const unseen=state.events.some(event=>event.action==='emergency-recovery'&&!acknowledged.has(event.eventId));
   const check=(record,field)=>{
    if(!record) return null;
    const lastPass=state.events.findLast(event=>event.status==='PASS'&&(field==='restore'?
     event.receipt?.stage==='restore-test': ['verify','integrity','restore-test'].includes(event.receipt?.stage)));
    return {backupId:record.backupId,status:record[field].status,at:record[field].at,
     lastPass:lastPass?{backupId:lastPass.backupId,at:lastPass.receipt?.restore?.at??lastPass.at}:null};
   };
   return {lastBackup:current?{backupId:current.backupId,status:'VERIFIED_COPY',at:current.createdAt}:null,
    integrity:check(integrity,'integrity'),lastRestoreTest:check(restore,'restore'),
    lastRealRecovery:recovery?{backupId:recovery.backupId,status:recovery.status,at:recovery.at,unseen}:
     state.historyKnown?{status:'NOT_PERFORMED',at:null,unseen:false}:null};
 }

 async adminSummary(claims) {
  // Use only the independently protected ledger. Do not query or wake Drive here.
  await this.#authority(claims);
  return this.#run(async state=>this.#summary(state,await this.#authority(claims)));
 }

 // Private release capture, using the existing encrypted archive and ledger.
 async releaseArchive(claims,{claim,operationId,commitSha}){
  if(!this.r1||claim?.kind!=='P22'||claim.binding!=='request:/_iam/r1/p22/admin/release-prepare'||
   !id(claim.operationId)||!id(operationId)||!(/^[a-f0-9]{40}$/).test(commitSha??''))
   fail('BACKUP_RELEASE_BINDING',403);
  const actor=await this.#authority(claims);
  if(actor.role!=='OWNER')fail('BACKUP_DENIED',403);
  const requestId=claim.operationId,key=digest([actor.uid,requestId]);
  const created=await this.handle(claims,'create',{requestId});
  if(created?.status!=='PASS'||!id(created.backupId))fail('BACKUP_RELEASE_CAPTURE_REQUIRED');
  const evidence=await this.#run(async(state,save)=>{
   const record=state.records[created.backupId],command=state.commands[key];
   if(!record||record.integrity?.status!=='PASS'||command?.status!=='PASS'||
    command.result?.backupId!==record.backupId||command.releaseEvidence!==undefined)
    fail('BACKUP_RELEASE_LEDGER_REQUIRED');
   await this.#verify(record);
   const again=await this.#authority(claims);
   if(again.role!=='OWNER'||again.uid!==actor.uid)fail('BACKUP_DENIED',403);
   const ledgerRecord={backupId:record.backupId,reference:record.reference,schemas:record.schemas,
    blobs:record.blobs,createdAt:record.createdAt,integrity:record.integrity,
    command:{fingerprint:command.fingerprint,status:command.status,result:command.result}};
   const proof={version:1,operationId,commitSha,claim,backupId:record.backupId,
    reference:record.reference,ledgerRef:digest(ledgerRecord),observedAt:this.clock()};
   command.releaseEvidence={...proof,readbackRef:digest(proof),ledgerRecord};
   await save();
   return command.releaseEvidence;
  });
  const observed=await this.ledger.readExisting(),saved=observed.commands?.[key]?.releaseEvidence;
  if(!saved||digest(saved)!==digest(evidence))fail('BACKUP_RELEASE_LEDGER_REQUIRED');
  return {backupId:evidence.backupId,reference:evidence.reference,ledgerRef:evidence.ledgerRef,
   readbackRef:evidence.readbackRef,observedAt:evidence.observedAt,
   claimDigest:createHash('sha256').update(JSON.stringify(claim),'utf8').digest('hex')};
 }

 async handle(claims,action,body) {
  if(!backupActions.has(action)) fail('BACKUP_ACTION_INVALID',404);
  const fields={list:[],create:['requestId'],tick:['requestId'],ack:['requestId','eventId'],
   pin:['requestId','backupId','pinned'],verify:['requestId','backupId'],'restore-test':['requestId','backupId'],
   settings:['requestId','policy'],maintenance:['requestId','backupId'],'retention-plan':['requestId','backupId']}[action];
  if(!body || Object.keys(body).length!==fields.length || fields.some(key=>!Object.hasOwn(body,key))) {
   fail('BACKUP_COMMAND_INVALID',422);
  }
  const actor=await this.#authority(claims);
  return this.#run(async(state,save,staging)=>{
   await this.#authority(claims);
   if(action==='list') return this.#view(state,actor);
   if(!id(body.requestId)) fail('BACKUP_REQUEST_ID',422);
   const key=digest([actor.uid,body.requestId]), fingerprint=digest([action,body]);
   const old=state.commands[key];
   if(old?.fingerprint!==undefined&&old.fingerprint!==fingerprint) fail('BACKUP_REQUEST_CONFLICT',409);
   if(old?.result) return old.result;
   state.commands[key]={fingerprint,status:'PENDING'};
   await save();
   let record,result;
   try {
    if(action==='create'||action==='tick') result=await this.#create(claims,state,save,staging,action==='tick');
    else if(action==='settings') {
     const policy=body.policy;
     const max={regular:120,verified:120,monthly:120,minimumPercent:100,windowHours:168,criticalIntervalMs:day};
     if(!policy || Object.keys(policy).length!==Object.keys(max).length||
        Object.entries(max).some(([key,limit])=>!Number.isSafeInteger(policy[key])||policy[key]<0||policy[key]>limit)) {
      fail('BACKUP_RETENTION_POLICY',422);
     }
     state.policy=policy;
     result={status:'PASS',policy};
    } else if(action==='ack') {
     if(!state.events.some(event=>event.action==='emergency-recovery'&&event.eventId===body.eventId)) fail('BACKUP_EVENT_UNKNOWN',404);
     if(!state.events.some(event=>event.action==='ack'&&event.actor===actor.uid&&event.ackFor===body.eventId)) {
      this.#event(state,{actor:actor.uid,action,ackFor:body.eventId,status:'PASS'});
     }
     result={status:'PASS',eventId:body.eventId};
    } else {
     if(!id(body.backupId)||!Object.hasOwn(state.records,body.backupId)) fail('BACKUP_NOT_FOUND',404);
     record=state.records[body.backupId];
     if(action==='pin') {
      if(typeof body.pinned!=='boolean') fail('BACKUP_PIN_INVALID',422);
      state.pins[record.backupId]=body.pinned;
      result={status:'PASS',pinned:body.pinned};
     } else if(action==='retention-plan') {
      const current=this.#policies(state,record,await this.budget(),key);
      result={status:current? 'PLAN_ONLY':'BLOCKED',...(current??{code:'BACKUP_RETENTION_GUARD'})};
     } else {
      const stage=action==='maintenance'?safetyBudget(await this.budget(),this.clock(),state.policy??defaults):action;
      if(stage==='skip') result={status:'SKIPPED',code:'BACKUP_MAINTENANCE_BUDGET'};
      else {
       const groups=await this.#verify(record);
       record.integrity={status:'PASS',at:this.clock()};
       result={status:'PASS',stage,backupId:record.backupId,manifestHash:record.reference.manifestHash};
       if(stage==='restore-test') {
        record.restore={status:'RUNNING',at:this.clock()};
        const evidence=await this.#testRestore(groups,record);
        record.restore={status:'PASS',at:this.clock(),...evidence};
        result.restore=record.restore;
        if(action==='maintenance') result.retention=this.#policies(state,record,await this.budget(),key);
       }
      }
     }
    }
    await this.#authority(claims);
   } catch(error) {
    if(record && ['verify','restore-test','maintenance'].includes(action)) {
     const failure={status:'FAIL',at:this.clock(),code:code(error)};
     if(record.restore?.status==='RUNNING') record.restore=failure;
     else record.integrity=failure;
    }
    this.#event(state,{actor:actor.uid,action,backupId:record?.backupId??null,status:'FAIL',code:code(error)});
    await save();
    throw error;
   }
   state.commands[key]={fingerprint,status:result.status,result};
   if(action!=='ack') this.#event(state,{actor:actor.uid,action,backupId:result.backupId??record?.backupId??null,
    status:result.status,receipt:result});
   await save();
   return result;
  });
 }

 #policies(state,newest,budget,commandKey) {
  const records=Object.values(state.records);
  if(state.last?.id!==newest.backupId||newest.restore?.status!=='PASS' ||
     newest.integrity?.status!=='PASS'||safetyBudget(budget,this.clock(),state.policy??defaults)!=='restore-test' ||
     budget.cleanupAffordable!==true ||
     Object.keys(state.pendingUploads??{}).length>0 ||
     Object.entries(state.commands).some(([key,command])=>key!==commandKey&&command.status==='PENDING') ||
     records.some(row=>row.active||row.integrity?.status!=='PASS'||row.restore?.status==='FAIL')) return null;
  const {regular,verified,monthly}=state.policy??defaults;
  const plan=retentionPlan(records,state.pins,this.clock(),{regular,verified,monthly});
  const referenced=new Set(records.filter(row=>plan.protected.includes(row.backupId)).flatMap(row=>row.blobs));
  return {...plan,preservedMedia:referenced.size,deleteAllowed:false};
 }
}
