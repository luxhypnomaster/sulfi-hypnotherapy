import {digest} from './contracts.mjs';
import {exactFields,identifier} from './package_manifest.mjs';
import {fail} from './security.mjs';

export const capsuleSha=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const categories=['preparation','induction','deepener','safePlace','work','integration',
 'progression','suggestions','exit','freeform'];
const types=['track','module','template'];
const audioFormats=['wav','m4a','mp3','aac','ogg'];
const tables=['audio_assets','module_definitions','session_templates','current_draft','session_runs',
 'run_events','history_attachments','app_counters','diary_author','diary_public','diary_removed','content_revisions'];
const mediaTables=new Set(['audio_assets','module_definitions','session_templates','content_revisions']);
const invalid=()=>fail('CAPSULE_MODEL_INVALID',422);
const object=v=>v && typeof v==='object' && !Array.isArray(v) ? v : invalid();
export const capsuleList=v=>Array.isArray(v) ? v : invalid();
const string=v=>typeof v==='string' ? v : invalid();
const optionalString=v=>v==null ? null : string(v);
const id=v=>typeof v==='string' && v.length>0 && v.length<=512 ? v : invalid();
const integer=v=>Number.isSafeInteger(v) ? v : invalid();
const optionalInt=v=>v==null ? null : integer(v);
const bool=v=>typeof v==='boolean' ? v : invalid();
const oneOf=(v,values)=>values.includes(v) ? v : invalid();
const fields=(value,allowed)=>{
 const v=object(value);
 if (Object.keys(v).some(k=>!allowed.has(k))) invalid();
 return v;
};
const exactRow=new Set(['id','payload']);
const keyFields=new Set(['type','logicalId','revision','digest']);
const trackFields=new Set(['id','title','filePath','durationMs','format','createdAt','category','fileSizeBytes',
 'description','section','tags','source','origin','contentHash','baseRevision','author','authorManaged']);
const modelFields=new Set(['id','title','name','description','version','origin','baseRevision','author',
 'parentRevision','createdAt','updatedAt','archived','source','items','tags','recommendedPhaseIds','plan','isDefault']);
const planFields=new Set(['steps','phases','groups','exitStepId']);
const stepFields=new Set(['id','kind','enabled','title','audioAssetId','groupId','description','delayBeforeSeconds','durationMs']);
const groupFields=new Set(['id','name','description','category']);
const phaseFields=new Set(['id','typeId','title','enabled','children']);
const childFields=new Set(['id','title','description','definitionId','definitionVersion','sourceRevision',
 'baseFingerprint','detached','enabled','items']);
const rawRevisionFields=new Set(['schema',...keyFields,'payload','dependencies','parent','declaredVersion']);
const lexical=(a,b)=>a<b ? -1 : a>b ? 1 : 0;

export function parseCapsuleJson(value) {
 let parsed;
 try { parsed=JSON.parse(value); } catch { return invalid(); }
 const stack=[[parsed,0]];
 let count=0;
 while (stack.length) {
  const [node,depth]=stack.pop();
  if (depth>64 || ++count>1000000) fail('CAPSULE_LIMIT',422);
  if (typeof node==='number' && !Number.isSafeInteger(node)) invalid();
  if (node && typeof node==='object') {
   for (const child of Object.values(node)) stack.push([child,depth+1]);
  }
 }
 return parsed;
}

function timestamp(v,{utc=false}={}) {
 // The importer emits milliseconds plus optional microseconds. A legacy naive
 // template timestamp would be interpreted in the Android device's timezone.
 const match=string(v).match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}:?\d{2})?$/);
 if (!match || (utc && !match[3])) fail('CAPSULE_TIMESTAMP_UNSUPPORTED',422);
 const [,date,fraction='',zone]=match;
 const fixed=fraction.padEnd(6,'0');
 const clock=Date.parse(date+'.'+fixed.slice(0,3)+(zone??'Z'));
 if (!Number.isFinite(clock)) invalid();
 const normal=new Date(clock).toISOString();
 if (normal.length!==24) invalid();
 return normal.slice(0,23)+(fixed.slice(3)==='000' ? '' : fixed.slice(3))+(zone ? 'Z' : '');
}

function revisionKey(value) {
 const v=fields(value,keyFields);
 const revision=typeof v.revision==='number' ? String(integer(v.revision)) : string(v.revision);
 if (!revision || revision.length>128 || !capsuleSha(v.digest)) invalid();
 return {type:oneOf(v.type,types),logicalId:id(v.logicalId),revision,digest:v.digest};
}

function normalizeStep(value) {
 const v=fields(value,stepFields);
 const kind=oneOf(v.kind,['audio','silence','freeWork','voiceRecording']);
 const enabled=bool(v.enabled??true),audioAssetId=optionalString(v.audioAssetId);
 const delayBeforeSeconds=integer(v.delayBeforeSeconds??0),durationMs=optionalInt(v.durationMs);
 if (delayBeforeSeconds<0 || delayBeforeSeconds>5995 || durationMs<0 ||
     (kind==='audio' && !audioAssetId)) invalid();
 return {id:id(v.id),kind,...(!enabled?{enabled:false}:{}),title:string(v.title),
  audioAssetId,groupId:optionalString(v.groupId),description:string(v.description??''),delayBeforeSeconds,durationMs};
}

function normalizeChild(value) {
 const v=fields(value,childFields);
 const description=string(v.description??''),detached=bool(v.detached??false);
 return {id:id(v.id),title:string(v.title),...(description?{description}:{}),
  definitionId:optionalString(v.definitionId),definitionVersion:optionalInt(v.definitionVersion),
  ...(v.sourceRevision==null?{}:{sourceRevision:revisionKey(v.sourceRevision)}),
  baseFingerprint:optionalString(v.baseFingerprint),...(detached?{detached:true}:{}),
  enabled:bool(v.enabled??true),items:capsuleList(v.items).map(normalizeStep)};
}

function normalizePlan(value) {
 const v=fields(value,planFields);
 const flat=capsuleList(v.steps).map(normalizeStep);
 const phases=v.phases==null ? null : capsuleList(v.phases).map(value=>{
  const p=fields(value,phaseFields);
  return {id:id(p.id),typeId:string(p.typeId),title:string(p.title),enabled:bool(p.enabled??true),
   children:capsuleList(p.children).map(normalizeChild)};
 });
 const groups=capsuleList(v.groups??[]).map(value=>{
  const group=fields(value,groupFields),description=string(group.description??'');
  return {id:id(group.id),name:string(group.name),...(description?{description}:{}),
   ...(group.category==null?{}:{category:oneOf(group.category,categories)})};
 });
 const steps=phases===null ? flat : phases.flatMap(p=>p.children.flatMap(c=>c.items));
 assertUniqueSteps(steps);
 return {steps,...(phases===null?{}:{phases}),groups,exitStepId:optionalString(v.exitStepId)};
}

function assertUniqueSteps(steps) {
 if (new Set(steps.map(step=>step.id)).size!==steps.length) invalid();
}

function normalizeModel(type,value) {
 const v=fields(value,modelFields);
 const parent=v.parentRevision==null ? {} : {parentRevision:revisionKey(v.parentRevision)};
 const common={id:id(v.id),origin:string(v.origin??'personal'),baseRevision:integer(v.baseRevision??1),
  author:optionalString(v.author),...parent};
 if (type==='template') return {...common,name:string(v.name),description:string(v.description),
  plan:normalizePlan(v.plan),version:integer(v.version),isDefault:bool(v.isDefault),
  createdAt:timestamp(v.createdAt,{utc:true}),updatedAt:timestamp(v.updatedAt,{utc:true})};
 const items=capsuleList(v.items).map(normalizeStep);
 assertUniqueSteps(items);
 return {...common,title:string(v.title),description:string(v.description??''),
  tags:capsuleList(v.tags??[]).map(string),recommendedPhaseIds:capsuleList(v.recommendedPhaseIds??[]).map(string),
  version:integer(v.version??1),archived:bool(v.archived??false),source:'localUser',
  updatedAt:timestamp(v.updatedAt),items};
}

function validateTrack(value,files,{archived=false}={}) {
 const v=fields(value,trackFields);
 id(v.id); string(v.title); timestamp(v.createdAt); oneOf(v.category,categories); oneOf(v.format,audioFormats);
 for (const name of ['description','source','origin','author']) optionalString(v[name]);
 optionalInt(v.baseRevision);
 if (v.authorManaged!==undefined) integer(v.authorManaged);
 oneOf(v.section??'general',['general','suggestions','personal']);
 capsuleList(parseCapsuleJson(string(v.tags??'[]'))).forEach(string);
 if (integer(v.durationMs)<1 || integer(v.fileSizeBytes)<1) invalid();
 const {contentHash:hash,filePath}=v;
 if (archived && hash==null && filePath==null) return;
 if (!capsuleSha(hash) || (filePath!==undefined && filePath!==null && filePath!=='capsule://'+hash)) invalid();
 if (!archived && (filePath!=='capsule://'+hash || files.get(hash)!==v.fileSizeBytes)) {
  fail('CAPSULE_BLOB_REFERENCE_MISMATCH',422);
 }
}

function stableRootOrder(roots) {
 return roots.toSorted((a,b)=>lexical(a.type,b.type)||lexical(a.logicalId,b.logicalId));
}

export function declaredCapsuleRoots(roots) {
 const list=capsuleList(roots);
 if (!list.length || list.length>64) fail('CAPSULE_ROOTS_INVALID',422);
 const result=list.map(value=>{
  if (!exactFields(value,keyFields)) fail('CAPSULE_ROOTS_INVALID',422);
  const root=revisionKey(value);
  if (!identifier(root.logicalId) || root.revision!==root.digest) fail('CAPSULE_ROOTS_INVALID',422);
  return root;
 });
 if (new Set(result.map(root=>root.type+':'+root.logicalId)).size!==result.length) fail('CAPSULE_ROOTS_INVALID',422);
 return stableRootOrder(result);
}

function normalizedRecords(manifest) {
 const records={...object(manifest.records)};
 if (manifest.databaseSchema<9 && !Object.hasOwn(records,'content_revisions')) records.content_revisions=[];
 if (manifest.databaseSchema<8 && !Object.hasOwn(records,'history_attachments')) records.history_attachments=[];
 if (Object.keys(records).length!==tables.length || tables.some(t=>!Array.isArray(records[t]))) invalid();
 if (tables.some(t=>!mediaTables.has(t) && records[t].length)) fail('CAPSULE_PRIVATE_RECORDS',422);
 if (tables.reduce((n,t)=>n+records[t].length,0)>16000) fail('CAPSULE_LIMIT',422);
 return records;
}

function readModels(records,table,type) {
 const models=new Map();
 for (const row of records[table]) {
  if (!exactFields(row,exactRow)) invalid();
  const raw=object(parseCapsuleJson(string(row.payload)));
  const normalized=normalizeModel(type,raw);
  if (row.id!==normalized.id || models.has(row.id)) invalid();
  models.set(row.id,{raw,normalized});
 }
 return models;
}

function validateOrigins(raw) {
 const origins=capsuleList(raw??[]);
 if (origins.length>2000) fail('CAPSULE_LIMIT',422);
 for (const origin of origins) {
  const v=object(origin);
  revisionKey(v.key);
  if (v.origin!=='official' || typeof v.catalogItemId!=='string' || !/^[\w-]{1,120}$/.test(v.catalogItemId) ||
      typeof v.sourceEndpoint!=='string' ||
      !(v.sourceEndpoint==='https://protocol22-staging-protokol22.onreza.app/_staging' ||
        /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(v.sourceEndpoint))) invalid();
 }
}

function validateRetained(rows,files) {
 const seen=new Set();
 for (const row of rows) {
  if (!exactFields(row,exactRow) || seen.has(row.id)) invalid();
  seen.add(row.id);
  const revision=fields(parseCapsuleJson(string(row.payload)),rawRevisionFields);
  const {type,logicalId,revision:pin,digest:hash}=revisionKey({
   type:revision.type,logicalId:revision.logicalId,revision:revision.revision,digest:revision.digest,
  });
  const payload=object(revision.payload);
  const identity={type,logicalId,payload,dependencies:capsuleList(revision.dependencies).map(revisionKey),
   parent:revision.parent==null?null:revisionKey(revision.parent),declaredVersion:optionalInt(revision.declaredVersion)};
  if (revision.schema!==1 || row.id!==type+':'+logicalId+':'+pin ||
      payload.id!==logicalId || pin!==hash || digest(identity)!==hash) invalid();
  if (type==='track') validateTrack(payload,files,{archived:true});
  else normalizeModel(type,payload);
 }
}

function buildCapsuleGraph(manifest,files,{projection=false}={}) {
 const records=normalizedRecords(manifest);
 validateOrigins(manifest.catalogOrigins);
 validateRetained(records.content_revisions,files);
 const nodes=[],tracks=new Map(),modules=new Map(),usedBlobs=new Set(),projectionRecords=[];
 function add(type,payload,dependencies,declaredVersion,parent=null) {
  const identity={type,logicalId:payload.id,payload,dependencies,parent,declaredVersion};
  const rev=digest(identity),key={type,logicalId:payload.id,revision:rev,digest:rev};
  nodes.push({key,dependencies});
  if(projection)projectionRecords.push({key,dependencies,payload});
  return key;
 }
 for (const raw of records.audio_assets) {
  const row=object(raw);
  if (tracks.has(row.id)) invalid();
  const track=manifest.databaseSchema===6 ? {...row,authorManaged:row.origin==='supplied'||row.section!=='personal'?1:0} : row;
  validateTrack(track,files);
  usedBlobs.add(track.contentHash);
  tracks.set(track.id,add('track',track,[],optionalInt(track.baseRevision)));
 }
 if (usedBlobs.size!==files.size) fail('CAPSULE_BLOB_UNREFERENCED',422);
 const moduleRows=readModels(records,'module_definitions','module');
 const templateRows=readModels(records,'session_templates','template');
 const audio=steps=>[...new Set(steps.map(step=>step.audioAssetId).filter(value=>value!==null))].map(id=>{
  if (!tracks.has(id)) fail('CAPSULE_DEPENDENCY_MISSING',422);
  return tracks.get(id);
 });
 for (const {normalized:v} of moduleRows.values()) {
  const parent=v.parentRevision??null;
  const contentOnly=digest({type:'module',logicalId:v.id,payload:v,dependencies:[],parent,declaredVersion:v.version});
  modules.set(v.id,{version:v.version,contentOnly,key:add('module',v,audio(v.items),v.version,parent)});
 }
 for (const {normalized:v} of templateRows.values()) {
  const dependencies=audio(v.plan.steps);
  const definitions=new Set();
  for (const phase of v.plan.phases??[]) {
   for (const child of phase.children) {
    const module=modules.get(child.definitionId),source=child.sourceRevision;
    if (source && (source.type!=='module' || source.logicalId!==child.definitionId || source.revision!==source.digest)) {
     fail('CAPSULE_DEPENDENCIES_MISMATCH',422);
    }
    if (module && module.version===child.definitionVersion) {
     if (source && ![module.key.digest,module.contentOnly].includes(source.digest)) fail('CAPSULE_DEPENDENCIES_MISMATCH',422);
     if (!definitions.has(child.definitionId)) {
      definitions.add(child.definitionId);
      dependencies.push(module.key);
     }
    }
   }
  }
  add('template',v,dependencies,v.version,v.parentRevision??null);
 }
 const rawAudio=new Set();
 for (const {raw} of [...moduleRows.values(),...templateRows.values()]) {
  if (raw.archived===true && Object.hasOwn(raw,'items')) continue;
  const stack=[raw];
  while (stack.length) {
   const value=stack.pop();
   if (!value || typeof value!=='object') continue;
   if (typeof value.audioAssetId==='string') rawAudio.add(value.audioAssetId);
   for (const child of Object.values(value)) stack.push(child);
  }
 }
 if ([...rawAudio].some(id=>!tracks.has(id)) ||
     digest([...rawAudio].sort())!==digest(capsuleList(manifest.dependencies))) fail('CAPSULE_DEPENDENCIES_MISMATCH',422);
 const referenced=new Set(nodes.flatMap(node=>node.dependencies.map(key=>key.digest)));
 const roots=declaredCapsuleRoots(stableRootOrder(nodes.map(node=>node.key).filter(key=>!referenced.has(key.digest))));
 const graph={nodes:nodes.toSorted((a,b)=>lexical(a.key.digest,b.key.digest)),
  blobs:[...files.entries()].sort(([a],[b])=>lexical(a,b)).map(([sha256,byteLength])=>({sha256,byteLength}))};
 return {roots,closureHash:digest(graph),projectionRecords};
}

export function capsuleClosure(manifest,files) {
 const {roots,closureHash}=buildCapsuleGraph(manifest,files);
 return {roots,closureHash};
}

/** C-B A1. Derive projection facts from the same validated immutable identities
 * as capsuleClosure. Ordered projection edges are not the package closure
 * preimage. This is an internal integrity producer, not a publication grant. */
const projectionRef=k=>({type:k.type==='template'?'program':k.type,
 logicalId:k.logicalId,revisionId:k.revision,sha256:k.digest});
const projectionKey=r=>JSON.stringify([r.type,r.logicalId,r.revisionId,r.sha256]);
const projectionMime={mp3:'audio/mpeg',m4a:'audio/mp4',aac:'audio/aac',wav:'audio/wav',ogg:'audio/ogg'};
const projectionHold=()=>fail('PROJECTION_SOURCE_UNRESOLVED',409);
export function capsuleProjectionFacts(manifest,descriptors){
 if(!Array.isArray(descriptors)||descriptors.length>64)projectionHold();
 const files=new Map();
 for(const f of descriptors){
  if(!f||Object.keys(f).length!==3||!capsuleSha(f.sha256)||
     !Number.isSafeInteger(f.byteLength)||f.byteLength<1||
     !Object.values(projectionMime).includes(f.mime)||files.has(f.sha256))projectionHold();
  files.set(f.sha256,f);
 }
 const {roots,closureHash,projectionRecords}=buildCapsuleGraph(manifest,
  new Map([...files].map(([hash,f])=>[hash,f.byteLength])),{projection:true});
 const moduleVersions=new Map(projectionRecords.filter(n=>n.key.type==='module')
  .map(n=>[n.key.digest,n.payload.version]));
 const nodes=projectionRecords.map(({key,dependencies,payload})=>{
  const ordered=[];
  const from=(type,id)=>dependencies.find(k=>k.type===type&&k.logicalId===id);
  const steps=items=>{
   for(const step of items)if(step.audioAssetId!==null){
    const target=from('track',step.audioAssetId);
    if(!target)projectionHold();
    ordered.push(target);
   }
  };
  if(key.type==='module')steps(payload.items);
  if(key.type==='template'){
   if(payload.plan.phases===undefined)steps(payload.plan.steps);
   else for(const phase of payload.plan.phases)for(const child of phase.children){
    const module=from('module',child.definitionId);
    if(module&&moduleVersions.get(module.digest)===child.definitionVersion)ordered.push(module);
    else if(child.sourceRevision||child.definitionId!==null&&!child.detached)projectionHold();
    steps(child.items);
   }
  }
  // The graph retains every original dependency, including disabled/duplicate
  // step references. Never use a package hash as a projection subgraph hash.
  if(digest([...new Set(ordered.map(k=>k.digest))].sort())!==
     digest([...new Set(dependencies.map(k=>k.digest))].sort()))projectionHold();
  const file=key.type==='track'?files.get(payload.contentHash):null;
  if(key.type==='track'&&(!file||file.mime!==projectionMime[payload.format]||
     file.byteLength!==payload.fileSizeBytes))projectionHold();
  return {ref:projectionRef(key),dependencies:ordered.map(projectionRef),fileSha256:file?.sha256??null};
 });
 return {roots,closureHash,nodes,files:[...files.values()].sort((a,b)=>lexical(a.sha256,b.sha256))};
}

/** Exact canonical roots, including supported v2 courses, from registered META
 * payloads already checked by the SQL/archive caller. No legacy guessing.
 * Equal immutable identities across capsules must have equal projection facts. */
export function catalogProjectionFacts(base,metas){
 if(base?.schemaVersion!==1||!Array.isArray(base.items)||base.items.length>256||!(metas instanceof Map))projectionHold();
 const nodes=new Map(),ids=new Map(),files=new Map(),roots=new Map(),items=new Map();
 const addNode=n=>{
  const k=projectionKey(n.ref),id=JSON.stringify([n.ref.type,n.ref.logicalId,n.ref.revisionId]);
  if(nodes.has(k)&&digest(nodes.get(k))!==digest(n)||ids.has(id)&&ids.get(id)!==k)projectionHold();
  nodes.set(k,n);ids.set(id,k);
  if(nodes.size>4096)projectionHold();
 };
 const addFile=f=>{
  const prior=files.get(f.sha256);
  if(prior&&digest(prior)!==digest(f))projectionHold();
  files.set(f.sha256,f);
  if(files.size>16384)projectionHold();
 };
 for(const item of base.items){
  if(items.has(item.contentId))projectionHold();
  items.set(item.contentId,item);
  if(item.course)continue;
  const meta=metas.get(item.contentId);
  if(!item.capsuleV2||!meta||meta.schemaVersion!==2||meta.scope!==base.scope||
     meta.contentId!==item.contentId||digest(meta)!==item.sha256||
     meta.closureHash!==item.capsuleV2.closureHash||
     digest(meta.roots)!==digest(item.capsuleV2.roots))projectionHold();
  const facts=capsuleProjectionFacts(meta.manifest,meta.files);
  if(facts.roots.length!==1||digest(facts.roots)!==digest(meta.roots)||
     facts.closureHash!==meta.closureHash||facts.roots[0].revision!==item.revisionId)projectionHold();
  facts.nodes.forEach(addNode);facts.files.forEach(addFile);
  roots.set(item.contentId,projectionRef(facts.roots[0]));
 }
 for(const item of base.items){
  if(!item.course)continue;
  const c=item.course;
  if(c.schemaVersion!==2||!Array.isArray(c.programs)||c.programs.length<1||c.programs.length>200||
     digest({courseId:item.contentId,course:c})!==item.sha256)projectionHold();
  const stepIds=new Set(),programIds=new Set(),dependencies=[],canonical=[];
  for(const s of c.programs){
   const pin=s?.pin,target=items.get(pin?.contentId),ref=roots.get(pin?.contentId);
   if(!identifier(s?.stepId)||!identifier(s?.programId)||stepIds.has(s.stepId)||programIds.has(s.programId)||
      !pin||Object.keys(pin).length!==4||!target||!ref||ref.type!=='program'||ref.logicalId!==s.programId||
      target.revisionId!==pin.revisionId||target.sha256!==pin.sha256||
      target.capsuleV2?.closureHash!==pin.closureHash)projectionHold();
   stepIds.add(s.stepId);programIds.add(s.programId);dependencies.push(ref);
   canonical.push({contentId:pin.contentId,revisionId:pin.revisionId,sha256:pin.sha256});
  }
  if(digest(canonical)!==digest(item.dependencies))projectionHold();
  const ref={type:'course',logicalId:item.contentId,revisionId:item.revisionId,sha256:item.sha256};
  addNode({ref,dependencies,fileSha256:null});roots.set(item.contentId,ref);
 }
 return {items:base.items.map(item=>({contentId:item.contentId,revisionId:item.revisionId,
  sha256:item.sha256,packageClosureHash:item.capsuleV2?.closureHash??null,node:roots.get(item.contentId)})),
  nodes:[...nodes.values()].sort((a,b)=>lexical(projectionKey(a.ref),projectionKey(b.ref))),
  files:[...files.values()].sort((a,b)=>lexical(a.sha256,b.sha256))};
}

// Read-only card model facts from the same exact graph identity. Never
// export manifest provenance/author/visibility as an authorization assertion.
export function capsuleProjectionCardModels(manifest,descriptors){
 const facts=capsuleProjectionFacts(manifest,descriptors);
 const {projectionRecords}=buildCapsuleGraph(manifest,
  new Map(descriptors.map(f=>[f.sha256,f.byteLength])),{projection:true});
 const byRef=new Map(projectionRecords.map(({key,payload})=>[projectionKey(projectionRef(key)),payload]));
 return facts.nodes.map(({ref})=>{
  const model=byRef.get(projectionKey(ref));
  if(!model)projectionHold();
  return {ref,title:ref.type==='program'?model.name:model.title,
   description:model.description??'',durationMs:ref.type==='track'?model.durationMs:null};
 });
}

// C-B/B: exact reverse closure over the already verified current companion.
 // No logical-id-only substitution and no assumption that a model digest is
 // a package ROOT hash. The caller must reconstruct every affected root.
export function cascadeAffectedRoots(current,contentId,oldFacts,newFacts){
 const hold=()=>fail('V2_ACTIVE_DEPENDENT',409);
 const logical=r=>JSON.stringify([r.type,r.logicalId]);
 if(oldFacts.roots.length!==1||newFacts.roots.length!==1)hold();
 const oldRoot=projectionRef(oldFacts.roots[0]),newRoot=projectionRef(newFacts.roots[0]);
 if(logical(oldRoot)!==logical(newRoot)||projectionKey(oldRoot)===projectionKey(newRoot))hold();
 const oldNodes=new Map(oldFacts.nodes.map(n=>[projectionKey(n.ref),n]));
 const newNodes=new Map(newFacts.nodes.map(n=>[projectionKey(n.ref),n]));
 const currentNodes=new Map(current.nodes.map(n=>[projectionKey(n.ref),n]));
 const selected=current.items.find(i=>i.contentId===contentId);
 if(!selected||projectionKey(selected.node)!==projectionKey(oldRoot))hold();
 const reverse=new Map(),seen=new Set(),pending=[];
 for(const n of current.nodes)for(const d of n.dependencies){
  const k=projectionKey(d);
  if(!currentNodes.has(k))hold();
  if(!reverse.has(k))reverse.set(k,new Set());
  reverse.get(k).add(projectionKey(n.ref));
 }
 for(const [k,n] of oldNodes){
  const observed=currentNodes.get(k);
  if(!observed||digest({ref:observed.ref,dependencies:observed.dependencies,fileSha256:observed.fileSha256})!==digest(n))hold();
  if(!newNodes.has(k))pending.push(k);
 }
 // Different live revisions of the same introduced identity are ambiguous
 // unless they belong to the exact selected old closure.
 const introduced=new Set(newFacts.nodes.filter(n=>!oldNodes.has(projectionKey(n.ref))).map(n=>logical(n.ref)));
 for(const n of current.nodes)if(introduced.has(logical(n.ref))&&!oldNodes.has(projectionKey(n.ref))&&!newNodes.has(projectionKey(n.ref)))hold();
 while(pending.length){
  const k=pending.pop();
  if(seen.has(k))continue;
  seen.add(k);
  if(seen.size>4096)hold();
  for(const parent of reverse.get(k)??[])pending.push(parent);
 }
 const affected=current.items.filter(i=>seen.has(projectionKey(i.node)));
 if(!affected.some(i=>i.contentId===contentId))hold();
 return affected;
}

// Select only immutable models reachable in the already verified parent META.
 // Rebuild and compare exact identities before exporting a child manifest.
 // No retained history, unrelated rows, private tables or original origins.
export function selectiveCapsuleManifest(manifest,descriptors,node){
 const full=capsuleProjectionFacts(manifest,descriptors);
 const byRef=new Map(full.nodes.map(n=>[projectionKey(n.ref),n]));
 const selected=new Set();
 const walk=ref=>{
  const k=projectionKey(ref),n=byRef.get(k);
  if(!n)projectionHold();
  if(selected.has(k))return;
  selected.add(k);
  for(const d of n.dependencies)walk(d);
 };
 walk(node);
 const {projectionRecords}=buildCapsuleGraph(manifest,
  new Map(descriptors.map(f=>[f.sha256,f.byteLength])),{projection:true});
 const records=Object.fromEntries(tables.map(t=>[t,[]])),hashes=new Set();
 for(const r of projectionRecords){
  if(!selected.has(projectionKey(projectionRef(r.key))))continue;
  const {key,payload}=r;
  // Do not export a lineage reference whose disclosure is unqualified.
  if(payload.parentRevision||payload.parent)projectionHold();
  if(key.type==='track'){
   records.audio_assets.push(payload);hashes.add(payload.contentHash);
  }else records[key.type==='module'?'module_definitions':'session_templates']
   .push({id:key.logicalId,payload:JSON.stringify(payload)});
 }
 const files=descriptors.filter(f=>hashes.has(f.sha256));
 const body={format:'sulfi-capsule',schema:1,databaseSchema:9,scope:'catalog-selection',
  records,files:files.map(f=>({path:'blobs/'+f.sha256,sha256:f.sha256,bytes:f.byteLength})),
  // A standalone track is a root, not an audio reference from a model.
  dependencies:node.type==='track'?[]:records.audio_assets.map(r=>r.id).sort()};
 const projected={...body,id:digest(body)};
 const facts=capsuleProjectionFacts(projected,files);
 const original=full.nodes.filter(n=>selected.has(projectionKey(n.ref)));
 if(facts.roots.length!==1||projectionKey(projectionRef(facts.roots[0]))!==projectionKey(node)||
    digest(facts.nodes.toSorted((a,b)=>lexical(projectionKey(a.ref),projectionKey(b.ref))))!==
    digest(original.toSorted((a,b)=>lexical(projectionKey(a.ref),projectionKey(b.ref)))))projectionHold();
 return {manifest:projected,files,facts};
}
