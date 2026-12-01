import {digest} from './contracts.mjs';
import {identifier,packageScope,revisionId as snapshotId} from './package_manifest.mjs';
import {fail} from './security.mjs';

export const sha256Id=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
export const hasFields=(value,fields)=>value && typeof value==='object' &&
 !Array.isArray(value) && Object.keys(value).length===fields.length &&
 fields.every(key=>Object.hasOwn(value,key));
const text=(value,max,controls=/[\u0000-\u001f\u007f]/u)=>typeof value==='string' &&
 value.length<=max && value.trim()===value && !controls.test(value);
const safeParagraph=/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;

export function courseRequest(action,body) {
 if (body.scope!==packageScope) fail('SCOPE_DENIED',403);
 const common=['scope','courseId'];
 const publication=[...common,'requestId','expectedCatalogRevision','expectedCourseRevisionId','definition'];
 const step=[...common,'courseRevisionId','stepId'];
 const exact={
  publish:publication, get:common,
  admit:[...step,'snapshotId','reuseInstalled'],
  install:[...step,'requestId','operationId','manifestHash','transferReceiptId','localCommit'],
 }[action];
 if (!hasFields(body,exact) || !identifier(body.courseId) ||
     (action==='publish' && (
      !identifier(body.requestId) || !Number.isSafeInteger(body.expectedCatalogRevision) ||
      body.expectedCatalogRevision<1 ||
      !(body.expectedCourseRevisionId===null || sha256Id(body.expectedCourseRevisionId)))) ||
     (['admit','install'].includes(action) && (!sha256Id(body.courseRevisionId) || !identifier(body.stepId))) ||
     (action==='admit' && (!snapshotId(body.snapshotId) || typeof body.reuseInstalled!=='boolean')) ||
     (action==='install' && (
      !identifier(body.requestId) || !identifier(body.operationId) || !sha256Id(body.manifestHash) ||
      typeof body.transferReceiptId!=='string' || !/^package-media:[a-f0-9]{64}$/.test(body.transferReceiptId) ||
      !hasFields(body.localCommit,['programId','programRevisionId','zipSha256']) ||
      !identifier(body.localCommit.programId) || !sha256Id(body.localCommit.programRevisionId) ||
      !sha256Id(body.localCommit.zipSha256)))) fail('COURSE_REQUEST_INVALID',422);
 return body;
}

export function courseEntry(courseId,definition,items,edition) {
 if (!hasFields(definition,['title','annotation','description','programs']) ||
     !text(definition.title,160) || !definition.title || !text(definition.annotation,400,safeParagraph) ||
     !text(definition.description,2000,safeParagraph) || !Array.isArray(definition.programs) ||
     definition.programs.length<1 || definition.programs.length>200) fail('COURSE_DEFINITION_INVALID',422);
 const byId=new Map(items.map(item=>[item.contentId,item]));
 const steps=new Set(), programs=new Set();
 const dependencies=definition.programs.map(step=>{
  if (!hasFields(step,['stepId','programId','programRevisionId','catalogItemId','zipSha256']) ||
      ![step.stepId,step.programId,step.catalogItemId].every(identifier) ||
      !sha256Id(step.programRevisionId) || !sha256Id(step.zipSha256) ||
      steps.has(step.stepId) || programs.has(step.programId) || step.catalogItemId===courseId) {
   fail('COURSE_STEP_INVALID',422);
  }
  steps.add(step.stepId);
  programs.add(step.programId);
  const item=byId.get(step.catalogItemId);
  const root=item?.capsuleRoots?.[0];
  if (!item || item.mime!=='application/zip' || item.revisionId!==step.zipSha256 ||
      item.sha256!==step.zipSha256 || item.capsuleRoots?.length!==1 ||
      root?.type!=='template' || root.logicalId!==step.programId ||
      root.revision!==step.programRevisionId || root.digest!==step.programRevisionId) {
   fail('COURSE_PROGRAM_NOT_CURRENT',409);
  }
  return {contentId:item.contentId,revisionId:item.revisionId,sha256:item.sha256};
 });
 const course={schemaVersion:1,...definition};
 const sha256=digest({courseId,course});
 return {contentId:courseId,revisionId:digest({courseId,edition,sha256}),sha256,title:course.title,dependencies,course};
}

export const publicationRoles=new Set(['OWNER','ADMIN']);

export function courseProgramManifest(step,item) {
 const root={contentId:step.catalogItemId,revisionId:step.zipSha256,sha256:step.zipSha256};
 return {schemaVersion:1,root,files:[{...root,byteLength:item.byteLength,mime:item.mime}]};
}
