import {digest} from '../core/contracts.mjs';
import {identifier,transferDescriptor} from '../core/package_manifest.mjs';
import {fail} from '../core/security.mjs';

// Controlled planner only. Its callbacks model trusted SQL scope/ACL and
// committed storage lookup. No HTTP, database writes or provider I/O.
const domainId=value=>typeof value==='string' && /^[A-Za-z0-9:_-]{1,160}$/.test(value);
const shaId=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const bytes=value=>Number.isSafeInteger(value) && value>0;
const key=({sha256,byteLength})=>sha256+':'+byteLength;
const bound=value=>typeof value==='string' && /^[A-Za-z0-9_-]{1,160}$/.test(value);

export async function planVerifiedMovement({
 direction,principal,domain,closure,present=[],authorize,lookup,
}) {
 if (!['upload','download'].includes(direction) || !domainId(domain) ||
     !bound(principal?.uid) || !bound(principal?.iid) || !Number.isSafeInteger(principal?.roleVersion) ||
     principal.roleVersion<1 || !Number.isSafeInteger(principal.installationGeneration) || principal.installationGeneration<0 ||
     (direction==='upload' && !['OWNER','ADMIN'].includes(principal.role)) ||
     typeof authorize!=='function' || typeof lookup!=='function') fail('PLAN_SCOPE_DENIED',403);
 if (!Array.isArray(closure) || !closure.length || closure.length>64 ||
     !Array.isArray(present) || present.length>64 || (direction==='upload' && present.length>0)) fail('PLAN_INVALID',422);
 for (const hint of present) if (!shaId(hint?.sha256) || !bytes(hint.byteLength)) fail('PLAN_INVALID',422);

 const physical=new Map(),refs=new Set();
 for (const file of closure) {
  if (!file || !identifier(file.contentId) || !identifier(file.revisionId) ||
      !shaId(file.sha256) || !transferDescriptor(file)) fail('PLAN_INVALID',422);
  const ref=file.contentId+':'+file.revisionId;
  if (refs.has(ref)) fail('PLAN_INVALID',422);
  refs.add(ref);
  if (!await authorize({principal,domain,direction,file})) fail('PLAN_FILE_DENIED',403);
  const candidate=physical.get(file.sha256);
  if (candidate && (candidate.byteLength!==file.byteLength || candidate.mime!==file.mime)) {
   fail('PLAN_HASH_DESCRIPTOR_CONFLICT',422);
  }
  const exact={contentId:file.contentId,revisionId:file.revisionId};
  if (candidate) candidate.references.push(exact);
  else physical.set(file.sha256,{sha256:file.sha256,byteLength:file.byteLength,mime:file.mime,references:[exact]});
 }
 const authorizedBytes=[...physical.values()].reduce((sum,file)=>sum+file.byteLength,0);
 if (authorizedBytes>512*1024*1024) fail('PLAN_LIMIT',422);
 // Lookups take place only after the whole logical closure passed ACL.
 const hints=new Set(present.map(key));
 const transfer=[],reuse=[],wait=[];
 for (const file of physical.values()) {
  const blob=await lookup(domain,file.sha256,file.byteLength);
  if (blob && (blob.domain!==domain || blob.sha256!==file.sha256 ||
      blob.byteLength!==file.byteLength || blob.mime!==file.mime)) fail('PLAN_STORAGE_BINDING_CHANGED',409);
  const committed=blob?.state==='committed' && blob.verified===true;
  if (direction==='download') {
   if (!committed) fail('PLAN_FILE_NOT_COMMITTED',409);
   (hints.has(key(file)) ? reuse : transfer).push(file);
  } else if (committed) reuse.push(file);
  else if (blob?.state==='uploading') wait.push(file);
  else if (!blob) transfer.push(file);
  else fail('PLAN_STORAGE_UNVERIFIED',409);
 }
 const scopePin={uid:principal.uid,iid:principal.iid,rv:principal.roleVersion,
  generation:principal.installationGeneration,domain};
 const plan={direction,transfer,reuse,wait};
 return {...plan,planHash:digest({scopePin,plan}),authorizedBytes,
  transferBytes:transfer.reduce((sum,file)=>sum+file.byteLength,0)};
}
