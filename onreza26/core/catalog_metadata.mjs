import {createHmac,timingSafeEqual} from 'node:crypto';
import {digest} from './contracts.mjs';
import {identifier} from './package_manifest.mjs';
import {fail} from './security.mjs';

const fields=['authorDisplayName','categoryIds','tags','language'];
const requestFields=['scope','contentId','revisionId','expectedCatalogRevision','expectedMetadataRevisionId','metadata'];
const sha=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const object=value=>value!==null && typeof value==='object' && !Array.isArray(value);
const text=(value,max)=>typeof value==='string' && value.length<=max && value===value.trim() &&
 !/[\u0000-\u001f\u007f]/u.test(value);
const list=(value,test)=>Array.isArray(value) && value.length<=32 &&
 value.every(test) && new Set(value).size===value.length;

export const catalogMetadataFields=[...fields,'metadataRevisionId'];

export function metadataProjection(item) {
 return Object.fromEntries(catalogMetadataFields.filter(key=>item?.[key]!==undefined)
  .map(key=>[key,item[key]]));
}

export function parseMetadataEdit(q,apply) {
 if (q.scope!=='client:public') fail('SCOPE_DENIED',403);
 const keys=apply ? [...requestFields,'previewId','requestId'] : requestFields;
 if (Object.keys(q).some(key=>!keys.includes(key)) || !identifier(q.contentId) ||
     !identifier(q.revisionId) || !Number.isSafeInteger(q.expectedCatalogRevision) ||
     q.expectedCatalogRevision<1 || !(q.expectedMetadataRevisionId===null || sha(q.expectedMetadataRevisionId)) ||
     (apply && (!identifier(q.requestId) || !sha(q.previewId)))) fail('INVALID_METADATA_EDIT',422);
 const m=q.metadata;
 if (!object(m) || Object.keys(m).length!==fields.length ||
     Object.keys(m).some(key=>!fields.includes(key)) || !text(m.authorDisplayName,160) ||
     !list(m.categoryIds,identifier) || !list(m.tags,tag=>text(tag,64) && tag.length>0) ||
     (m.language!==null && (typeof m.language!=='string' || m.language.length>35 ||
      !/^[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(m.language)))) fail('INVALID_CATALOG_METADATA',422);
 return q;
}

export const metadataRevision=(scope,item,metadata)=>digest({scope,contentId:item.contentId,revisionId:item.revisionId,metadata});

export function projectMetadataEdit(q,actor,item,key) {
 const metadataRevisionId=metadataRevision(q.scope,item,q.metadata);
 const preview={
  scope:q.scope,contentId:item.contentId,revisionId:item.revisionId,sha256:item.sha256,
  expectedCatalogRevision:q.expectedCatalogRevision,expectedMetadataRevisionId:q.expectedMetadataRevisionId,
  metadata:q.metadata,metadataRevisionId,
 };
 const previewId=createHmac('sha256',key).update('p22-metadata-preview-v1:')
  .update(digest({uid:actor.uid,preview})).digest('hex');
 return {preview,previewId};
}

export const matchesMetadataPreview=(provided,expected)=>
 timingSafeEqual(Buffer.from(provided,'hex'),Buffer.from(expected,'hex'));

// C-B/A editorial source. Version 2 has a separate exact request shape;
// do not extend the strict legacy metadata body. A first seed, a changed
// immutable node, or new provenance/visibility requires an admitted source.
const exactProjectionFields=(v,ks)=>object(v)&&Object.keys(v).length===ks.length&&
 ks.every(k=>Object.hasOwn(v,k));
const projectionHold=()=>fail('PROJECTION_CARD_SOURCE_REQUIRED',409);
export const projectionRefKey=r=>JSON.stringify([r.type,r.logicalId,r.revisionId,r.sha256]);
const projectionRef=r=>exactProjectionFields(r,['type','logicalId','revisionId','sha256'])&&
 ['track','module','program','course'].includes(r.type)&&identifier(r.logicalId)&&identifier(r.revisionId)&&sha(r.sha256);
const projectionId=v=>typeof v==='string'&&/^sha256-[a-f0-9]{64}$/.test(v);
const cardKeys=['title','annotation','description','durationMs','durationEstimate','coverSha256','type','categoryIds','provenance','visibility'];
const projectionCategory=c=>exactProjectionFields(c,['id','name','order'])&&identifier(c.id)&&
 text(c.name,160)&&c.name.length>0&&Number.isSafeInteger(c.order);
const imageMime=v=>['image/png','image/jpeg','image/webp'].includes(v);
export function parseProjectionMetadataEdit(q,apply){
 const keys=['schemaVersion','scope','expectedCatalogRevision','expectedSnapshotId','expectedProjectionId',
  'categories','cards','coverBindings',...(apply?['requestId','previewId']:[])];
 if(!exactProjectionFields(q,keys)||q.schemaVersion!==2||q.scope!=='client:public'||
    !Number.isSafeInteger(q.expectedCatalogRevision)||q.expectedCatalogRevision<1||
    !projectionId(q.expectedSnapshotId)||!(q.expectedProjectionId===null||projectionId(q.expectedProjectionId))||
    !Array.isArray(q.categories)||q.categories.length>256||q.categories.some(c=>!projectionCategory(c))||
    new Set(q.categories.map(c=>c.id)).size!==q.categories.length||
    !Array.isArray(q.cards)||q.cards.length>4096||
    !Array.isArray(q.coverBindings)||q.coverBindings.length>4096||
    apply&&(!identifier(q.requestId)||!sha(q.previewId)))fail('INVALID_PROJECTION_METADATA',422);
 if(q.expectedProjectionId===null){
  parseProjectionEditorial({cards:q.cards,coverBindings:q.coverBindings});
  return q;
 }
 const refs=new Set(),categories=new Set(q.categories.map(c=>c.id));
 for(const entry of q.cards){
  const c=entry?.card;
  if(!exactProjectionFields(entry,['ref','card'])||!projectionRef(entry.ref)||
     refs.has(projectionRefKey(entry.ref))||!exactProjectionFields(c,cardKeys)||c.type!==entry.ref.type||
     !text(c.title,160)||!c.title.length||!text(c.annotation,400)||!text(c.description,2000)||
     !(c.durationMs===null||Number.isSafeInteger(c.durationMs)&&c.durationMs>=0)||
     typeof c.durationEstimate!=='boolean'||!(c.coverSha256===null||sha(c.coverSha256))||
     !list(c.categoryIds,identifier)||c.categoryIds.some(id=>!categories.has(id))||
     c.provenance==null||c.visibility==null)fail('INVALID_PROJECTION_METADATA',422);
  refs.add(projectionRefKey(entry.ref));
 }
 const bound=new Set();
 for(const x of q.coverBindings){
  const f=x?.source,k=x?.ref&&projectionRefKey(x.ref);
  if(!exactProjectionFields(x,['ref','source','operationId','receiptId'])||!projectionRef(x.ref)||
     !refs.has(k)||bound.has(k)||!identifier(x.operationId)||
     typeof x.receiptId!=='string'||!/^package-media:[a-f0-9]{64}$/.test(x.receiptId)||
     !exactProjectionFields(f,['contentId','revisionId','sha256','byteLength','mime'])||
     !identifier(f.contentId)||!identifier(f.revisionId)||!sha(f.sha256)||
     !Number.isSafeInteger(f.byteLength)||f.byteLength<1||f.byteLength>512*1024*1024||!imageMime(f.mime))
   fail('INVALID_PROJECTION_COVER',422);
  bound.add(k);
 }
 return q;
}
// Carry only the exact existing cards for retained graph nodes. Never
// fabricate cards for new revisions or infer public visibility from a hash.
// Root title/category changes from existing canonical v1 metadata CAS are
// projected, but new dictionary IDs must already be declared.
export function projectionMetadataSource(previous,next,facts,prior,edit=null,verifiedCovers=new Map()){
 if(!prior||prior.schemaVersion!==2)projectionHold();
 const oldCards=new Map(prior.nodes.map(n=>[projectionRefKey(n.ref),n.card]));
 const priorFiles=new Map(prior.files.map(f=>[f.sha256,f]));
 const previousItems=new Map(previous.items.map(i=>[i.contentId,i]));
 const nextItems=new Map(next.items.map(i=>[i.contentId,i]));
 const categories=edit?edit.categories:prior.categories;
 const byCategory=new Set(categories.map(c=>c.id));
 const requested=edit?new Map(edit.cards.map(c=>[projectionRefKey(c.ref),c.card])):null;
 if(requested&&requested.size!==facts.nodes.length)projectionHold();
 const cards=[],coverFiles=new Map(),usedBindings=new Set();
 for(const n of facts.nodes){
  const key=projectionRefKey(n.ref),old=oldCards.get(key);
  if(!old)projectionHold();
  const proposed=requested?.get(key);
  if(edit&&(!proposed||digest(proposed.provenance)!==digest(old.provenance)||
      digest(proposed.visibility)!==digest(old.visibility)||
      proposed.durationMs!==old.durationMs||proposed.durationEstimate!==old.durationEstimate))
   projectionHold();
  const card={...(proposed??old)};
  // Multiple canonical root aliases of the same model must not introduce
  // contradictory editorial data. Nested cards have no guessed root mapping.
  const rootValues=[];
  for(const root of facts.items.filter(i=>projectionRefKey(i.node)===key)){
   const current=nextItems.get(root.contentId),before=previousItems.get(root.contentId);
   if(!current||!before)projectionHold();
   if(current.title!==before.title||digest(current.categoryIds??[])!==digest(before.categoryIds??[]))
    rootValues.push({title:current.title,categoryIds:current.categoryIds??[]});
   if(edit&&(card.title!==current.title||digest(card.categoryIds)!==digest(current.categoryIds??[])))
    fail('PROJECTION_ROOT_METADATA_CONFLICT',409);
  }
  if(rootValues.length){
   if(rootValues.some(value=>digest(value)!==digest(rootValues[0])))fail('PROJECTION_ROOT_METADATA_CONFLICT',409);
   Object.assign(card,rootValues[0]);
   // Check every alias, not only the changed one.
   for(const root of facts.items.filter(i=>projectionRefKey(i.node)===key)){
    const item=nextItems.get(root.contentId);
    if(card.title!==item.title||digest(card.categoryIds)!==digest(item.categoryIds??[]))
     fail('PROJECTION_ROOT_METADATA_CONFLICT',409);
   }
  }
  if(card.categoryIds.some(id=>!byCategory.has(id)))fail('PROJECTION_CATEGORY_REQUIRED',409);
  if(card.coverSha256!==null){
   let descriptor;
   if(card.coverSha256===old.coverSha256)descriptor=priorFiles.get(card.coverSha256);
   else {descriptor=verifiedCovers.get(key);usedBindings.add(key);}
   if(!descriptor||descriptor.sha256!==card.coverSha256||!imageMime(descriptor.mime))
    fail('PROJECTION_COVER_PROOF_REQUIRED',409);
   const other=coverFiles.get(descriptor.sha256);
   if(other&&digest(other)!==digest(descriptor))fail('PROJECTION_COVER_DESCRIPTOR_CONFLICT',409);
   coverFiles.set(descriptor.sha256,descriptor);
  }
  cards.push({ref:n.ref,card});
 }
 if(usedBindings.size!==verifiedCovers.size)fail('PROJECTION_COVER_BINDING_UNUSED',409);
 return {cards,categories,coverFiles:[...coverFiles.values()].sort((a,b)=>a.sha256.localeCompare(b.sha256))};
}

// Seed and new-node editor input deliberately excludes server provenance,
// visibility and duration. Exact fields and bounds apply before any effect.
export function parseProjectionEditorial(value){
 if(!exactProjectionFields(value,['cards','coverBindings'])||
    !Array.isArray(value.cards)||value.cards.length>4096||
    !Array.isArray(value.coverBindings)||value.coverBindings.length>4096)
  fail('INVALID_PROJECTION_EDITORIAL',422);
 const refs=new Map();
 for(const entry of value.cards){
  const c=entry?.card;
  if(!exactProjectionFields(entry,['ref','card'])||!projectionRef(entry.ref)||
     refs.has(projectionRefKey(entry.ref))||
     !exactProjectionFields(c,['title','annotation','description','categoryIds','coverSha256'])||
     !text(c.title,160)||!c.title.length||!text(c.annotation,400)||!text(c.description,2000)||
     !list(c.categoryIds,identifier)||!(c.coverSha256===null||sha(c.coverSha256)))
   fail('INVALID_PROJECTION_EDITORIAL',422);
  refs.set(projectionRefKey(entry.ref),c);
 }
 const bindings=new Set();
 for(const x of value.coverBindings){
  const f=x?.source,k=x?.ref&&projectionRefKey(x.ref);
  if(!exactProjectionFields(x,['ref','source','operationId','receiptId'])||!projectionRef(x.ref)||
     !refs.has(k)||bindings.has(k)||!identifier(x.operationId)||
     !/^package-media:[a-f0-9]{64}$/.test(x.receiptId??'')||
     !exactProjectionFields(f,['contentId','revisionId','sha256','byteLength','mime'])||
     !identifier(f.contentId)||!identifier(f.revisionId)||!sha(f.sha256)||
     !Number.isSafeInteger(f.byteLength)||f.byteLength<1||f.byteLength>512*1024*1024||
     !imageMime(f.mime)||refs.get(k).coverSha256!==f.sha256)
   fail('INVALID_PROJECTION_COVER',422);
  bindings.add(k);
 }
 for(const [k,c] of refs)if((c.coverSha256!==null)!==bindings.has(k))
  fail('PROJECTION_COVER_PROOF_REQUIRED',409);
 return value;
}
export function assertEditorialRefs(editorial,refs){
 const exact=new Set(refs.map(projectionRefKey));
 if(editorial.cards.some(x=>!exact.has(projectionRefKey(x.ref))))
  fail('PROJECTION_EDITORIAL_REF_MISMATCH',409);
}
// Only the qualified protected seed/new-node producer invokes this. Canonical
// root aliases, verified model identities and explicit editorial inputs are
// independent sources; they must agree. No unknown legacy root is omitted.
export function qualifiedProjectionSource(previous,next,facts,prior,editorial,categories,verifiedCovers,carriedCourses=new Map()){
 parseProjectionEditorial(editorial);
 const input=new Map(editorial.cards.map(x=>[projectionRefKey(x.ref),x.card]));
 const priorNodes=new Map((prior?.nodes??[]).map(n=>[projectionRefKey(n.ref),n]));
 const priorFiles=new Map((prior?.files??[]).map(f=>[f.sha256,f]));
 const items=new Map(next.items.map(i=>[i.contentId,i]));
 const models=facts.cardModels;
 if(!(models instanceof Map))projectionHold();
 const ids=new Set(categories.map(c=>c.id)),cards=[],covers=new Map(),used=new Set(),carriedUsed=new Set();
 for(const n of facts.nodes){
  const k=projectionRefKey(n.ref),old=priorNodes.get(k)?.card,source=input.get(k),model=models.get(k);
  const oldRef=carriedCourses.get(k),carried=oldRef?priorNodes.get(projectionRefKey(oldRef))?.card:null;
  if(oldRef){
   if(old||source||!carried||n.ref.type!=='course'||oldRef.type!=='course'||
      oldRef.logicalId!==n.ref.logicalId||projectionRefKey(oldRef)===k)projectionHold();
   carriedUsed.add(k);
  }
  if(!model||(!old&&!source&&!carried)||(old&&source))projectionHold();
  const roots=facts.items.filter(i=>projectionRefKey(i.node)===k);
  const canonical=roots.map(r=>items.get(r.contentId));
  if(canonical.some(x=>!x))projectionHold();
  const expected=canonical.length?{title:canonical[0].title,categoryIds:canonical[0].categoryIds??[]}:null;
  if(expected&&canonical.some(x=>x.title!==expected.title||digest(x.categoryIds??[])!==digest(expected.categoryIds)))
   fail('PROJECTION_ROOT_METADATA_CONFLICT',409);
  const card={...(source??old??carried),type:n.ref.type,
   durationMs:model.durationMs,durationEstimate:false,
   provenance:roots.length?'P22_PUBLISHED':'P22_PUBLISHED_DEPENDENCY',
   visibility:roots.length?'public':'closure'};
  if(expected&&(card.title!==expected.title||digest(card.categoryIds)!==digest(expected.categoryIds)))
   fail('PROJECTION_ROOT_METADATA_CONFLICT',409);
  if(source&&!expected&&card.title!==model.title)fail('PROJECTION_MODEL_TITLE_MISMATCH',409);
  if(card.categoryIds.some(id=>!ids.has(id)))fail('PROJECTION_CATEGORY_REQUIRED',409);
  if(card.coverSha256!==null){
   const f=source?verifiedCovers.get(k):priorFiles.get(card.coverSha256);
   if(!f||f.sha256!==card.coverSha256||!imageMime(f.mime))fail('PROJECTION_COVER_PROOF_REQUIRED',409);
   if(source)used.add(k);
   if(covers.has(f.sha256)&&digest(covers.get(f.sha256))!==digest(f))fail('PROJECTION_COVER_DESCRIPTOR_CONFLICT',409);
   covers.set(f.sha256,f);
  }
  if(source)input.delete(k);
  cards.push({ref:n.ref,card});
 }
 if(input.size||used.size!==verifiedCovers.size||carriedUsed.size!==carriedCourses.size)fail('PROJECTION_EDITORIAL_REF_MISMATCH',409);
 return {cards,categories,coverFiles:[...covers.values()].sort((a,b)=>a.sha256.localeCompare(b.sha256))};
}
