import {digest,verifyCatalogProjectionAudioClosure} from './contracts.mjs';
import {inspectCapsuleManifest} from './capsule_zip.mjs';
import {exactFields,identifier,packageScope,transferDescriptor} from './package_manifest.mjs';
import {capsuleSha,selectiveCapsuleManifest,capsuleProjectionFacts} from './capsule_models.mjs';
import {fail} from './security.mjs';

export const capability='p22.files.v2';
export const fields=(value,...keys)=>exactFields(value,new Set(keys));
export const sha=capsuleSha;
export const descriptorFields=['sha256','byteLength','mime'];
export const descriptorValid=file=>fields(file,...descriptorFields) && sha(file.sha256) &&
 transferDescriptor(file) && file.mime.startsWith('audio/');
export const exactPin=pin=>fields(pin,'contentId','revisionId','sha256','closureHash') &&
 identifier(pin.contentId) && sha(pin.revisionId) && sha(pin.sha256) && sha(pin.closureHash);
export const blobFile=file=>({...file,contentId:'p22-v2-blob-'+file.sha256,revisionId:file.sha256});
export const same=(a,b)=>a!==undefined && b!==undefined && digest(a)===digest(b);

const audioMime={mp3:'audio/mpeg',m4a:'audio/mp4',aac:'audio/aac',wav:'audio/wav',ogg:'audio/ogg'};
export function inspectMeta(scope,contentId,meta) {
 if (scope!==packageScope || !identifier(contentId) || contentId.startsWith('p22-v2-') ||
     !fields(meta,'title','manifest','files') || typeof meta.title!=='string' || !meta.title.length ||
     meta.title.length>160 || meta.title.trim()!==meta.title || /[\u0000-\u001f\u007f]/u.test(meta.title) ||
     !Array.isArray(meta.files) || meta.files.length>64 || meta.files.some(file=>!descriptorValid(file))) {
  fail('V2_META_INVALID',422);
 }
 const files=meta.files.toSorted((a,b)=>a.sha256.localeCompare(b.sha256));
 const sizes=new Map(files.map(file=>[file.sha256,file.byteLength]));
 if (sizes.size!==files.length || files.reduce((total,file)=>total+file.byteLength,0)>512*1024*1024) fail('V2_META_INVALID',422);
 const result=inspectCapsuleManifest(meta.manifest,sizes);
 if (result.roots.length!==1) fail('V2_ROOT_REQUIRED',422);
 // The capsule model validates local filenames and content hashes. Preserve the format of every blob.
 const byHash=new Map(files.map(file=>[file.sha256,file.mime]));
 for (const track of meta.manifest.records.audio_assets) {
  const extension=track.format;
  if (!extension || byHash.get(track.contentHash)!==audioMime[extension]) fail('V2_MIME_MISMATCH',422);
 }
 const {roots,closureHash}=result;
 const [root]=roots;
 const payload={schemaVersion:2,scope,contentId,title:meta.title,manifest:meta.manifest,files,roots,closureHash};
 const entry={contentId,revisionId:root.revision,sha256:digest(payload),closureHash};
 return {pin:entry,payload};
}

export const childCapability='p22.children.v1';
export const childNodeValid=n=>fields(n,'type','logicalId','revisionId','sha256')&&
 ['track','module','program'].includes(n.type)&&identifier(n.logicalId)&&sha(n.revisionId)&&sha(n.sha256);
const nodeKey=n=>JSON.stringify([n.type,n.logicalId,n.revisionId,n.sha256]);
const childHold=()=>fail('V2_CHILD_MAPPING_REQUIRED',409);
export function childRequest(q){
 if(!fields(q,'scope','requestId','snapshotId','projectionId','parentPin','node','subgraphHash','present')||
    q.scope!==packageScope||!identifier(q.requestId)||
    !/^sha256-[a-f0-9]{64}$/.test(q.snapshotId??'')||!/^sha256-[a-f0-9]{64}$/.test(q.projectionId??'')||
    !exactPin(q.parentPin)||!childNodeValid(q.node)||!sha(q.subgraphHash)||
    !Array.isArray(q.present)||q.present.length>64||q.present.some(f=>!descriptorValid(f))||
    new Set(q.present.map(f=>f.sha256)).size!==q.present.length)fail('V2_CHILD_INVALID',422);
 return q;
}
// Inputs are server-resolved current canonical snapshot, verified companion,
// and exact full META. This mapping never interprets a model digest as ROOT.
export function childProjectionBinding(baseHead,base,projection,parentMeta,q){
 const {head,snapshot}=projection;
 if(baseHead.snapshotId!==q.snapshotId||head.snapshotId!==q.projectionId||
    base.scope!==q.scope||snapshot.scope!==q.scope)childHold();
 const parent=base.items.find(i=>i.contentId===q.parentPin.contentId);
 const parentItem=snapshot.items.find(i=>i.contentId===q.parentPin.contentId);
 const pinOf=i=>({contentId:i.contentId,revisionId:i.revisionId,sha256:i.sha256,closureHash:i.capsuleV2?.closureHash});
 if(!parent?.capsuleV2||parent.course||!same(pinOf(parent),q.parentPin)||!parentItem||
    parentItem.sha256!==parent.sha256||nodeKey(parentItem.node)===nodeKey(q.node))childHold();
 const checked=inspectMeta(q.scope,q.parentPin.contentId,{title:parentMeta.title,manifest:parentMeta.manifest,files:parentMeta.files});
 if(!same(checked.pin,q.parentPin)||!same(checked.payload,parentMeta))childHold();
 const byRef=new Map(snapshot.nodes.map(n=>[nodeKey(n.ref),n])),reverse=new Map();
 for(const n of snapshot.nodes)for(const d of n.dependencies){
  const k=nodeKey(d);
  if(!reverse.has(k))reverse.set(k,new Set());
  reverse.get(k).add(nodeKey(n.ref));
 }
 const descendants=root=>{
  const seen=new Set(),pending=[nodeKey(root)];
  while(pending.length){
   const k=pending.pop();if(seen.has(k))continue;
   const n=byRef.get(k);if(!n||seen.size>=4096)childHold();
   seen.add(k);pending.push(...n.dependencies.map(nodeKey));
  }
  return seen;
 };
 const childKeys=descendants(q.node),parentKeys=descendants(parentItem.node);
 if([...childKeys].some(k=>!parentKeys.has(k)))childHold();
 const related=new Set(childKeys),pending=[...childKeys];
 while(pending.length){
  for(const k of reverse.get(pending.pop())??[]){
   if(!related.has(k)){if(related.size>=4096)childHold();related.add(k);pending.push(k);}
  }
 }
 const mappings=[],roots=new Map(),items=new Map(base.items.map(i=>[i.contentId,i]));
 const blobHashes=new Set(parentMeta.files.map(f=>f.sha256));
 for(const k of [...related].sort()){
  const n=byRef.get(k);
  // Only fully qualified direct canonical roots. Course and nested-only
  // nodes have no independent existing ROOT vocabulary and remain HOLD.
  if(n?.card.visibility!=='public'||n.card.provenance!=='P22_PUBLISHED')childHold();
  const candidates=snapshot.items.filter(i=>nodeKey(i.node)===k);
  if(!candidates.length)childHold();
  const pins=[];
  for(const r of candidates){
   const i=items.get(r.contentId);
   if(!i?.capsuleV2||i.course||!exactPin(pinOf(i))||
      r.revisionId!==i.revisionId||r.sha256!==i.sha256||r.packageClosureHash!==i.capsuleV2.closureHash)childHold();
   const root=i.capsuleV2.roots?.[0];
   if(i.capsuleV2.roots.length!==1||!root||
      !same(n.ref,{type:root.type==='template'?'program':root.type,logicalId:root.logicalId,
       revisionId:root.revision,sha256:root.digest}))childHold();
   const pin=pinOf(i);pins.push(pin);roots.set(pin.contentId,pin);
   // All audio in each corresponding root remains subject to current deny.
   for(const f of verifyCatalogProjectionAudioClosure(n.ref,snapshot.nodes,snapshot.files,n.subgraphHash).files)blobHashes.add(f.sha256);
  }
  mappings.push({node:n.ref,rootPins:pins.sort((a,b)=>a.contentId.localeCompare(b.contentId))});
 }
 if(!roots.has(q.parentPin.contentId))childHold();
 const audio=verifyCatalogProjectionAudioClosure(q.node,snapshot.nodes,snapshot.files,q.subgraphHash);
 const selective=selectiveCapsuleManifest(parentMeta.manifest,parentMeta.files,q.node);
 const selected=inspectMeta(q.scope,q.parentPin.contentId,{title:parentMeta.title,manifest:selective.manifest,files:selective.files});
 if(!same(audio.files,selective.files)||selected.pin.revisionId!==q.node.revisionId||
    selected.payload.roots[0].digest!==q.node.sha256)childHold();
 // Compare the ordered graph independently from the package closure hash.
 const nodes=selective.facts.nodes.map(n=>{
  const actual=byRef.get(nodeKey(n.ref));
  if(!actual||!same(n.dependencies,actual.dependencies)||n.fileSha256!==actual.fileSha256)childHold();
  return actual;
 });
 // Covers are validated internally against the full descriptor index; only
 // the audio closure is exported in the child view.
 verifyCatalogProjectionAudioClosure(q.node,nodes,snapshot.files,q.subgraphHash);
 const child={schemaVersion:1,parentPin:q.parentPin,node:q.node,subgraphHash:q.subgraphHash,
  files:selective.files,manifest:selective.manifest};
 const denyBinding={schemaVersion:1,snapshotHashes:[baseHead.snapshotHash,head.snapshotHash].sort(),
  rootPins:[...roots.values()].sort((a,b)=>a.contentId.localeCompare(b.contentId)),mappings,
  blobHashes:[...blobHashes].sort()};
 return {child,denyBinding};
}
