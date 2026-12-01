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
