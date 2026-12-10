import existing from '../../experimental/catalog_snapshot.cjs';
export const {canonical,digest,validateSnapshot}=existing;

/** C-A A1: pure projection audio graph. Integrity only: this does not authorize
 * a snapshot, media, an installation, publication or a new wire version. */
const caExact=(v,keys)=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&
 Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const caId=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
const caSha=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const caAudio=v=>typeof v==='string'&&/^audio\/(mpeg|mp4|aac|wav|ogg)$/.test(v);
const caCover=v=>typeof v==='string'&&/^image\/(png|jpeg|webp)$/.test(v);
const caRefFields=['type','logicalId','revisionId','sha256'];
const caRefKey=r=>{
 if(!caExact(r,caRefFields)||!['track','module','program','course'].includes(r.type)||
    !caId(r.logicalId)||!caId(r.revisionId)||!caSha(r.sha256))throw Error('PROJECTION_REF_INVALID');
 return JSON.stringify(caRefFields.map(k=>r[k]));
};
const caDescriptor=f=>{
 if(!caExact(f,['sha256','byteLength','mime'])||!caSha(f.sha256)||
    !Number.isSafeInteger(f.byteLength)||f.byteLength<=0||f.byteLength>512*1024*1024||
    !(caAudio(f.mime)||caCover(f.mime)))throw Error('PROJECTION_DESCRIPTOR_INVALID');
 return {...f};
};
function caDescriptors(files,{sorted=false}={}){
 if(!Array.isArray(files)||files.length>16384)throw Error('SNAPSHOT_LIMIT');
 const map=new Map();let previous=null;
 for(const raw of files){
  const f=caDescriptor(raw);
  if(map.has(f.sha256)||sorted&&previous!==null&&previous>=f.sha256)
   throw Error('PROJECTION_DESCRIPTOR_CONFLICT');
  map.set(f.sha256,f);previous=f.sha256;
 }
 return map;
}
export function catalogProjectionAudioClosure(root,nodes,files){
 if(!Array.isArray(nodes)||nodes.length>4096)throw Error('SNAPSHOT_LIMIT');
 const descriptors=caDescriptors(files,{sorted:true}),index=new Map(),identities=new Map();
 for(const n of nodes){
  if(!caExact(n,['ref','dependencies','fileSha256','subgraphHash','card'])||
     !Array.isArray(n.dependencies)||!caSha(n.subgraphHash)||
     !(n.fileSha256===null||caSha(n.fileSha256))||
     !n.card||typeof n.card!=='object'||Array.isArray(n.card)||
     !Object.hasOwn(n.card,'coverSha256'))throw Error('PROJECTION_NODE_INVALID');
  const key=caRefKey(n.ref),id=JSON.stringify(caRefFields.slice(0,3).map(k=>n.ref[k]));
  if(index.has(key)||identities.has(id))throw Error('PROJECTION_NODE_CONFLICT');
  identities.set(id,n.ref.sha256);index.set(key,n);
  n.dependencies.forEach(caRefKey);
  if(n.fileSha256!==null&&!caAudio(descriptors.get(n.fileSha256)?.mime))
   throw Error('PROJECTION_AUDIO_DESCRIPTOR');
  if(n.card.coverSha256!==null&&(!caSha(n.card.coverSha256)||
      !caCover(descriptors.get(n.card.coverSha256)?.mime)))throw Error('PROJECTION_COVER_DESCRIPTOR');
 }
 const visiting=new Set(),heights=new Map(),audio=new Set();
 function visit(ref,depth){
  if(depth>64)throw Error('SNAPSHOT_LIMIT');
  const key=caRefKey(ref),n=index.get(key);
  if(!n)throw Error('MISSING_EXACT_DEPENDENCY');
  if(visiting.has(key))throw Error('DEPENDENCY_CYCLE');
  if(heights.has(key)){
   const h=heights.get(key);if(depth+h-1>64)throw Error('SNAPSHOT_LIMIT');return h;
  }
  visiting.add(key);let h=1;
  for(const d of n.dependencies)h=Math.max(h,1+visit(d,depth+1));
  if(n.fileSha256!==null)audio.add(n.fileSha256);
  visiting.delete(key);heights.set(key,h);return h;
 }
 visit(root,1);
 const selected=[...heights.keys()].sort().map(k=>{
  const n=index.get(k);return {ref:{...n.ref},dependencies:n.dependencies.map(d=>({...d})),fileSha256:n.fileSha256};
 });
 const reachable=[...audio].sort().map(k=>({...descriptors.get(k)}));
 const graph={root:{...root},nodes:selected,files:reachable};
 return {subgraphHash:digest(graph),files:reachable,requiredBytes:reachable.reduce((sum,f)=>sum+f.byteLength,0)};
}
export function verifyCatalogProjectionAudioClosure(root,nodes,files,expectedHash){
 if(!caSha(expectedHash))throw Error('PROJECTION_SUBGRAPH_HASH');
 const result=catalogProjectionAudioClosure(root,nodes,files);
 const node=nodes.find(n=>caRefKey(n.ref)===caRefKey(root));
 if(result.subgraphHash!==expectedHash||node.subgraphHash!==expectedHash)
  throw Error('PROJECTION_SUBGRAPH_HASH');
 return result;
}
/** Only an already verified current owner file index may be supplied. Null
 * means unknown, not zero; a descriptor match is not physical proof itself. */
export function catalogProjectionBytes(audioFiles,verifiedOwnerFiles=null){
 const required=caDescriptors(audioFiles);
 if([...required.values()].some(f=>!caAudio(f.mime)))throw Error('PROJECTION_AUDIO_DESCRIPTOR');
 const requiredBytes=[...required.values()].reduce((sum,f)=>sum+f.byteLength,0);
 if(verifiedOwnerFiles===null)return {requiredBytes,localBytes:null,missingBytes:null};
 const local=caDescriptors(verifiedOwnerFiles);
 let localBytes=0;
 for(const f of required.values()){
  const present=local.get(f.sha256);
  if(present&&(present.byteLength!==f.byteLength||present.mime!==f.mime))
   throw Error('PROJECTION_DESCRIPTOR_CONFLICT');
  if(present)localBytes+=f.byteLength;
 }
 return {requiredBytes,localBytes,missingBytes:requiredBytes-localBytes};
}

/** A1 envelope/root binding, not an authority check or complete graph proof.
 * Existing canonical v1 root is mandatory. Unknown legacy mapping fails
 * rather than dropping a root or manufacturing a logical identity. */
export function verifyCatalogProjectionBindingV2(baseHead,baseSnapshot,head,snapshot){
 const sf=['schemaVersion','scope','catalogRevision','createdAt','baseSnapshotId','items','nodes','files','categories','vitrineConfig','configRevision'];
 const hf=['schemaVersion','scope','catalogRevision','createdAt','baseSnapshotId','snapshotId','snapshotHash'];
 const bad=()=>{throw Error('PROJECTION_BINDING_INVALID');};
 if(!caExact(head,hf)||!caExact(snapshot,sf)||head.schemaVersion!==2||snapshot.schemaVersion!==2||
    head.scope!=='client:public'||snapshot.scope!==head.scope||baseHead?.schemaVersion!==1||
    baseSnapshot?.schemaVersion!==1||baseHead.scope!==head.scope||baseSnapshot.scope!==head.scope||
    !Number.isSafeInteger(head.catalogRevision)||head.catalogRevision<1||
    ![snapshot,baseHead,baseSnapshot].every(x=>x.catalogRevision===head.catalogRevision)||
    typeof head.createdAt!=='string'||!Number.isFinite(Date.parse(head.createdAt))||
    head.createdAt!==snapshot.createdAt||!caSha(baseHead.snapshotHash)||
    baseHead.snapshotId!=='sha256-'+baseHead.snapshotHash||digest(baseSnapshot)!==baseHead.snapshotHash||
    head.baseSnapshotId!==baseHead.snapshotId||snapshot.baseSnapshotId!==head.baseSnapshotId||
    !caSha(head.snapshotHash)||head.snapshotId!=='sha256-'+head.snapshotHash||
    digest(snapshot)!==head.snapshotHash)bad();
 validateSnapshot(baseSnapshot);
 if(!Array.isArray(snapshot.items)||snapshot.items.length>256||!Array.isArray(snapshot.nodes)||
    snapshot.nodes.length>4096||!Array.isArray(snapshot.categories)||snapshot.categories.length>256||
    Buffer.byteLength(canonical({source:'authoritative-sql',snapshot}),'utf8')>2*1024*1024)
  throw Error('SNAPSHOT_LIMIT');
 caDescriptors(snapshot.files,{sorted:true});
 if(snapshot.vitrineConfig===null?snapshot.configRevision!==null:
    (!Number.isSafeInteger(snapshot.configRevision)||snapshot.configRevision<1||
     snapshot.configRevision!==baseSnapshot.configRevision||
     baseSnapshot.vitrineConfig==null||digest(snapshot.vitrineConfig)!==digest(baseSnapshot.vitrineConfig)))bad();
 const categories=new Set();
 for(const c of snapshot.categories){
  if(!caExact(c,['id','name','order'])||!caId(c.id)||typeof c.name!=='string'||!c.name.trim()||
     !Number.isSafeInteger(c.order)||categories.has(c.id))bad();
  categories.add(c.id);
 }
 const refs=new Set();
 const cardFields=['title','annotation','description','durationMs','durationEstimate','coverSha256','type','categoryIds','provenance','visibility'];
 for(const n of snapshot.nodes){
  if(!caExact(n,['ref','dependencies','fileSha256','subgraphHash','card'])||!Array.isArray(n.dependencies)||
     !caSha(n.subgraphHash)||!(n.fileSha256===null||caSha(n.fileSha256))||!caExact(n.card,cardFields))bad();
  const key=caRefKey(n.ref),c=n.card;
  if(refs.has(key)||c.type!==n.ref.type||typeof c.title!=='string'||!c.title.trim()||c.title.length>160||
     typeof c.annotation!=='string'||c.annotation.length>400||typeof c.description!=='string'||c.description.length>2000||
     !(c.durationMs===null||Number.isSafeInteger(c.durationMs)&&c.durationMs>=0)||
     typeof c.durationEstimate!=='boolean'||!(c.coverSha256===null||caSha(c.coverSha256))||
     !Array.isArray(c.categoryIds)||new Set(c.categoryIds).size!==c.categoryIds.length||
     c.categoryIds.some(id=>!categories.has(id)))bad();
  // Exact provenance/visibility semantics remain a P22 authority gate.
  n.dependencies.forEach(caRefKey);refs.add(key);
 }
 const prior=new Map(baseSnapshot.items.map(i=>[i.contentId,i]));
 const roots=new Set();
 if(snapshot.items.length!==prior.size)bad();
 for(const r of snapshot.items){
  if(!caExact(r,['contentId','revisionId','sha256','packageClosureHash','node'])||
     !caId(r.contentId)||!caId(r.revisionId)||!caSha(r.sha256)||roots.has(r.contentId)||
     !(r.packageClosureHash===null||caSha(r.packageClosureHash)))bad();
  const item=prior.get(r.contentId);
  if(!item||item.revisionId!==r.revisionId||item.sha256!==r.sha256||
     (item.capsuleV2?.closureHash??null)!==r.packageClosureHash||!refs.has(caRefKey(r.node)))bad();
  let model;
  const roots0=item.capsuleV2?.roots??item.capsuleRoots;
  if(Array.isArray(roots0)&&roots0.length===1){
   const q=roots0[0];model={type:q.type==='template'?'program':q.type,logicalId:q.logicalId,revisionId:q.revision,sha256:q.digest};
  }else if(item.course&&[1,2].includes(item.course.schemaVersion)){
   model={type:'course',logicalId:item.contentId,revisionId:item.revisionId,sha256:item.sha256};
  }else throw Error('PROJECTION_ROOT_UNBOUND');
  if(caRefKey(model)!==caRefKey(r.node))throw Error('PROJECTION_ROOT_UNBOUND');
  roots.add(r.contentId);
 }
 // No route/cache/READY decision may be based on this alone.
 return true;
}

/** Union of already verified audio closures, never of cover bytes or hidden
 * catalog entries. Logical bytes count each selected closure separately. */
export function catalogProjectionAudioUnion(closures){
 if(!Array.isArray(closures)||closures.length>256)throw Error('SNAPSHOT_LIMIT');
 const union=new Map();let logicalBytes=0;
 for(const files of closures){
  const descriptors=caDescriptors(files);
  for(const f of descriptors.values()){
   if(!caAudio(f.mime))throw Error('PROJECTION_AUDIO_DESCRIPTOR');
   const old=union.get(f.sha256);
   if(old&&(old.byteLength!==f.byteLength||old.mime!==f.mime))throw Error('PROJECTION_DESCRIPTOR_CONFLICT');
   union.set(f.sha256,f);logicalBytes+=f.byteLength;
  }
  if(union.size>16384||!Number.isSafeInteger(logicalBytes))throw Error('SNAPSHOT_LIMIT');
 }
 const files=[...union.keys()].sort().map(k=>union.get(k));
 return {files,requiredBytes:files.reduce((sum,f)=>sum+f.byteLength,0),logicalBytes};
}

/** C-B A1: complete integrity proof over a candidate companion. Reuse the
 * C-A envelope and closure implementation; no authorization or byte proof. */
export function verifyCatalogProjectionCompleteV2(baseHead,baseSnapshot,head,snapshot){
 verifyCatalogProjectionBindingV2(baseHead,baseSnapshot,head,snapshot);
 if(baseHead.createdAt!==baseSnapshot.createdAt||head.createdAt!==baseHead.createdAt)
  throw Error('PROJECTION_BASE_TIME');
 const index=new Map(snapshot.nodes.map(n=>[caRefKey(n.ref),n]));
 const reached=new Set(),used=new Set();
 const walk=ref=>{
  const k=caRefKey(ref),n=index.get(k);
  if(!n)throw Error('MISSING_EXACT_DEPENDENCY');
  if(reached.has(k))return;
  reached.add(k);
  if(n.fileSha256!==null)used.add(n.fileSha256);
  if(n.card.coverSha256!==null)used.add(n.card.coverSha256);
  n.dependencies.forEach(walk);
 };
 // Verify bounded depth/cycles and every node hash before traversing.
 for(const n of snapshot.nodes)
  verifyCatalogProjectionAudioClosure(n.ref,snapshot.nodes,snapshot.files,n.subgraphHash);
 for(const r of snapshot.items)walk(r.node);
 if(reached.size!==index.size||used.size!==snapshot.files.length||
    snapshot.files.some(f=>!used.has(f.sha256)))throw Error('PROJECTION_UNREACHABLE_DATA');
 catalogProjectionAudioUnion(snapshot.items.map(r=>
  catalogProjectionAudioClosure(r.node,snapshot.nodes,snapshot.files).files));
 return true;
}

export function catalogProjectionHeadV2(snapshot){
 const snapshotHash=digest(snapshot);
 return {schemaVersion:2,scope:snapshot.scope,catalogRevision:snapshot.catalogRevision,
  createdAt:snapshot.createdAt,baseSnapshotId:snapshot.baseSnapshotId,
  snapshotId:'sha256-'+snapshotHash,snapshotHash};
}
export function catalogProjectionCompanion(baseHead,head){
 const {scope,catalogRevision,baseSnapshotId,snapshotId,snapshotHash}=head;
 if(scope!==baseHead.scope||catalogRevision!==baseHead.catalogRevision||
    baseSnapshotId!==baseHead.snapshotId)throw Error('PROJECTION_BINDING_INVALID');
 const key='catalog-projection-v2:'+digest([scope,catalogRevision,baseSnapshotId]);
 const fingerprint=digest({scope,catalogRevision,baseSnapshotId,
  baseSnapshotHash:baseHead.snapshotHash,snapshotId,snapshotHash});
 return {key,fingerprint,payload:head};
}
export function catalogProjectionCompanionKey(baseHead){
 return 'catalog-projection-v2:'+digest([baseHead.scope,baseHead.catalogRevision,baseHead.snapshotId]);
}
export function verifyCatalogProjectionSourceV2(snapshot,facts){
 const graphNodes=nodes=>nodes.map(({ref,dependencies,fileSha256})=>({ref,dependencies,fileSha256}));
 if(digest(snapshot.items)!==digest(facts.items)||
    digest(graphNodes(snapshot.nodes))!==digest(graphNodes(facts.nodes))||
    digest(snapshot.files.filter(f=>caAudio(f.mime)))!==digest(facts.files))
  throw Error('PROJECTION_SOURCE_MISMATCH');
 return true;
}
/** Cards, categories and covers must come from the future qualified producer.
 * No default/fabricated provenance, visibility, title, or category mapping. */
export function buildCatalogProjectionV2(baseHead,baseSnapshot,facts,{cards,categories,coverFiles}){
 if(!Array.isArray(cards)||!Array.isArray(categories)||!Array.isArray(coverFiles)||
    cards.length!==facts.nodes.length||facts.nodes.length>4096)throw Error('PROJECTION_CARD_SOURCE_REQUIRED');
 const cardMap=new Map();
 for(const c of cards){
  if(!caExact(c,['ref','card']))throw Error('PROJECTION_CARD_SOURCE_REQUIRED');
  const k=caRefKey(c.ref);
  if(cardMap.has(k))throw Error('PROJECTION_CARD_SOURCE_REQUIRED');
  cardMap.set(k,c.card);
 }
 if(coverFiles.some(f=>!caCover(f.mime)))throw Error('PROJECTION_COVER_DESCRIPTOR');
 const files=[...caDescriptors([...facts.files,...coverFiles]).values()]
  .sort((a,b)=>a.sha256<b.sha256?-1:a.sha256>b.sha256?1:0);
 const nodes=facts.nodes.map(n=>{
  const card=cardMap.get(caRefKey(n.ref));
  if(!card||card.provenance==null||card.visibility==null)throw Error('PROJECTION_CARD_SOURCE_REQUIRED');
  return {...n,card,subgraphHash:'0'.repeat(64)};
 });
 for(const n of nodes)n.subgraphHash=catalogProjectionAudioClosure(n.ref,nodes,files).subgraphHash;
 const snapshot={schemaVersion:2,scope:baseHead.scope,catalogRevision:baseHead.catalogRevision,
  createdAt:baseHead.createdAt,baseSnapshotId:baseHead.snapshotId,items:facts.items,nodes,files,categories,
  vitrineConfig:baseSnapshot.vitrineConfig??null,configRevision:baseSnapshot.configRevision??null};
 const head=catalogProjectionHeadV2(snapshot);
 verifyCatalogProjectionCompleteV2(baseHead,baseSnapshot,head,snapshot);
 verifyCatalogProjectionSourceV2(snapshot,facts);
 return {head,snapshot};
}

export function verifyCatalogProjectionRows(baseHead,baseRow,receipt,companionRow){
 if(!baseRow||baseRow.id!==baseHead.snapshotId||baseRow.scope!==baseHead.scope||
    baseRow.sha!==baseHead.snapshotHash||digest(baseRow.payload)!==baseRow.sha||
    !receipt||!companionRow)throw Error('PROJECTION_ROW_INTEGRITY');
 const head=receipt.payload,expected=catalogProjectionCompanion(baseHead,head);
 if(receipt.key!==expected.key||receipt.fingerprint!==expected.fingerprint||
    companionRow.id!==head.snapshotId||companionRow.scope!==head.scope||
    companionRow.sha!==head.snapshotHash||digest(companionRow.payload)!==companionRow.sha)
  throw Error('PROJECTION_ROW_INTEGRITY');
 verifyCatalogProjectionCompleteV2(baseHead,baseRow.payload,head,companionRow.payload);
 return {head,snapshot:companionRow.payload};
}
