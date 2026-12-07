import test from 'node:test';
import assert from 'node:assert/strict';
import {
 catalogProjectionAudioClosure,verifyCatalogProjectionAudioClosure,catalogProjectionBytes,
 verifyCatalogProjectionBindingV2,catalogProjectionAudioUnion,digest,
} from '../core/contracts.mjs';
import {AdminEvents,projectProgramRatingV2,programRatingV2AggregateChanged} from '../adapters/admin_events.mjs';
import {AdminV1} from '../adapters/admin_v1.mjs';

// Fixed cross-language vector. Test sources only; no route, DB or authority.
const hash=c=>c.repeat(64);
const root={type:'program',logicalId:'p',revisionId:'rp',sha256:hash('f')};
const a={type:'track',logicalId:'a',revisionId:'ra',sha256:hash('1')};
const b={type:'track',logicalId:'b',revisionId:'rb',sha256:hash('2')};
const audio={sha256:hash('a'),byteLength:7,mime:'audio/mpeg'};
const cover={sha256:hash('c'),byteLength:50,mime:'image/png'};
const expected='1c93cf31c2cf460e9cffc0350190f0395cc537a799c54fbc5eb7c0473fdd9f40';
const node=(ref,dependencies,fileSha256,coverSha256=null,subgraphHash=hash('0'))=>
 ({ref,dependencies,fileSha256,subgraphHash,card:{coverSha256}});
const graph=()=>[
 node(b,[],audio.sha256),
 node(root,[b,a],null,cover.sha256,expected),
 node(a,[],audio.sha256),
];

test('CA A1: exact tuple order, executable edge order, shared audio only',()=>{
 const nodes=graph();
 const result=verifyCatalogProjectionAudioClosure(root,nodes,[audio,cover],expected);
 assert.equal(result.requiredBytes,7);
 assert.deepEqual(result.files,[audio]);
 assert.equal(result.subgraphHash,expected);
 const alternate={...cover,sha256:hash('d'),byteLength:90};
 nodes[1].card.coverSha256=alternate.sha256;
 assert.equal(catalogProjectionAudioClosure(root,nodes,[audio,alternate]).subgraphHash,expected);
 nodes[1].dependencies=[a,b];
 assert.notEqual(catalogProjectionAudioClosure(root,nodes,[audio,alternate]).subgraphHash,expected);
 assert.throws(()=>verifyCatalogProjectionAudioClosure(root,nodes,[audio,alternate],expected),/PROJECTION_SUBGRAPH_HASH/);
});

test('CA A1: missing pins, cycles, conflicting descriptors, and cover/audio mix fail',()=>{
 let nodes=graph();
 nodes[1].dependencies=[{...a,sha256:hash('3')}];
 assert.throws(()=>catalogProjectionAudioClosure(root,nodes,[audio,cover]),/MISSING_EXACT_DEPENDENCY/);
 nodes=graph();nodes[1].dependencies=[root];
 assert.throws(()=>catalogProjectionAudioClosure(root,nodes,[audio,cover]),/DEPENDENCY_CYCLE/);
 assert.throws(()=>catalogProjectionAudioClosure(root,graph(),[audio,{...audio,byteLength:8},cover]),/PROJECTION_DESCRIPTOR_CONFLICT/);
 nodes=graph();nodes[0].fileSha256=cover.sha256;
 assert.throws(()=>catalogProjectionAudioClosure(root,nodes,[audio,cover]),/PROJECTION_AUDIO_DESCRIPTOR/);
});

test('CA B3: missing index is unknown, exact verified owner descriptors only',()=>{
 assert.deepEqual(catalogProjectionBytes([audio]),{requiredBytes:7,localBytes:null,missingBytes:null});
 assert.deepEqual(catalogProjectionBytes([audio],[]),{requiredBytes:7,localBytes:0,missingBytes:7});
 assert.deepEqual(catalogProjectionBytes([audio],[audio,cover]),{requiredBytes:7,localBytes:7,missingBytes:0});
 assert.throws(()=>catalogProjectionBytes([audio],[{...audio,mime:'audio/wav'}]),/PROJECTION_DESCRIPTOR_CONFLICT/);
});

test('CA C1a: first eligible vote visible; details suppressed, no zero fabrication',()=>{
 const base={programId:'p',ratingEpochId:'epoch',ratingRevision:2};
 const none=projectProgramRatingV2({...base,count:0,scoreSum:null}).rating;
 assert.equal(none.state,'NO_RATINGS');assert.equal(Object.hasOwn(none,'count'),false);
 const first=projectProgramRatingV2({...base,count:1,scoreSum:5}).rating;
 assert.equal(first.state,'VISIBLE');assert.equal(first.count,1);assert.equal(first.scoreSum,5);
 assert.equal(first.detailState,'SUPPRESSED');assert.equal(first.distribution,null);
 assert.equal(first.cohorts,null);
 assert.equal(programRatingV2AggregateChanged({count:1,scoreSum:5},{count:4,scoreSum:16}),true);
 assert.equal(programRatingV2AggregateChanged({count:4,scoreSum:16},{count:4,scoreSum:16}),false);
 assert.throws(()=>projectProgramRatingV2({...base,count:1,scoreSum:6}),/RATING_V2_AGGREGATE_INVALID/);
});

test('CA A1: companion binds exact base and five-field root, not legacy omissions',()=>{
 const model={type:'program',logicalId:'p',revisionId:hash('f'),sha256:hash('f')};
 const old={contentId:'capsule',revisionId:hash('f'),sha256:hash('e'),dependencies:[],
  capsuleV2:{closureHash:hash('d'),roots:[{type:'template',logicalId:'p',revision:hash('f'),digest:hash('f')}]}};
 const base={schemaVersion:1,scope:'client:public',catalogRevision:2,items:[old]};
 const baseHead={schemaVersion:1,scope:base.scope,catalogRevision:2,snapshotHash:digest(base),snapshotId:'sha256-'+digest(base)};
 const card={title:'P',annotation:'',description:'',durationMs:1000,durationEstimate:false,
  coverSha256:null,type:'program',categoryIds:[],provenance:'fixture',visibility:'fixture'};
 const snapshot={schemaVersion:2,scope:base.scope,catalogRevision:2,createdAt:'2026-12-06T10:00:00Z',
  baseSnapshotId:baseHead.snapshotId,items:[{contentId:old.contentId,revisionId:old.revisionId,sha256:old.sha256,
   packageClosureHash:old.capsuleV2.closureHash,node:model}],nodes:[{...node(model,[],null),card}],
  files:[],categories:[],vitrineConfig:null,configRevision:null};
 const headFor=x=>({schemaVersion:2,scope:x.scope,catalogRevision:x.catalogRevision,createdAt:x.createdAt,
  baseSnapshotId:x.baseSnapshotId,snapshotId:'sha256-'+digest(x),snapshotHash:digest(x)});
 assert.equal(verifyCatalogProjectionBindingV2(baseHead,base,headFor(snapshot),snapshot),true);
 const wrong={...snapshot,baseSnapshotId:'sha256-'+hash('b')};
 assert.throws(()=>verifyCatalogProjectionBindingV2(baseHead,base,headFor(wrong),wrong),/PROJECTION_BINDING_INVALID/);
 const missing={...snapshot,items:[]};
 assert.throws(()=>verifyCatalogProjectionBindingV2(baseHead,base,headFor(missing),missing),/PROJECTION_BINDING_INVALID/);
 const extra={...snapshot,items:[{...snapshot.items[0],legacy:true}]};
 assert.throws(()=>verifyCatalogProjectionBindingV2(baseHead,base,headFor(extra),extra),/PROJECTION_BINDING_INVALID/);
});

test('CA B3: unique and logical bytes differ; no cover charged as audio',()=>{
 assert.deepEqual(catalogProjectionAudioUnion([[audio],[audio]]),{files:[audio],requiredBytes:7,logicalBytes:14});
 assert.throws(()=>catalogProjectionAudioUnion([[audio],[{...audio,byteLength:8}]]),/PROJECTION_DESCRIPTOR_CONFLICT/);
 assert.throws(()=>catalogProjectionAudioUnion([[cover]]),/PROJECTION_AUDIO_DESCRIPTOR/);
});

// C1a §26.3: source assertions on the existing adapter and transaction
// boundary. The fake DB models rows only; it is not PostgreSQL/IAM proof.
function ratingFixture26(){
 const now=1796551200000,epoch='epoch-1',scope='client:public';
 const model={type:'template',logicalId:'program-1',revision:hash('e'),digest:hash('e')};
 const meta={schemaVersion:2,scope,contentId:'capsule-1',title:'Fixture',
  closureHash:hash('d'),roots:[model],files:[audio]};
 const item={contentId:meta.contentId,revisionId:model.revision,sha256:digest(meta),
  capsuleV2:{closureHash:meta.closureHash,roots:meta.roots}};
 const snapshot={schemaVersion:1,scope,catalogRevision:1,items:[item]};
 const head={scope,snapshotId:'sha256-'+digest(snapshot),snapshotHash:digest(snapshot)};
 const q={programId:model.logicalId,contentId:item.contentId,revisionId:item.revisionId};
 const claims={sid:'sid',sub:'reader',iid:'iid',rv:1,product:'CLIENT'};
 let revision=1,author='author',denial=null,authority=true,reads=0,brokenMeta=false;
 const events=new Map(),votes=new Map();
 function aggregate(){
  const values=[...votes.values()].filter(v=>v.dimension==='overall');
  return {n:values.length,sum:values.length?values.reduce((n,v)=>n+v.value,0):null};
 }
 const db={async query(sql,args=[]){
  const one=row=>({rows:row?[row]:[]});
  if(sql.includes('admin_tracking'))return one({started_ms:now});
  if(sql.includes('FROM p22_stage26.heads'))return one({payload:head});
  if(sql.includes('FROM p22_stage26.v2_meta'))return one(brokenMeta?null:{
   sha256:item.sha256,closure_hash:meta.closureHash,payload:meta});
  if(sql.includes('FROM p22_stage26.v2_blob_refs'))return {rows:[{sha256:audio.sha256,byte_length:audio.byteLength}]};
  if(sql.includes('iam_content_denials')){
   assert.deepEqual(args,[head.snapshotHash,item.sha256,[audio.sha256]]);
   return one(denial?{denied:1}:null);
  }
  if(sql.includes('CROSS JOIN LATERAL')){
   reads++;assert.match(sql,/p\.rating_revision,a\.n,a\.sum/);
   assert.match(sql,/epoch_id=e\.epoch_id/);
   assert.deepEqual(args,[q.programId,q.contentId,q.revisionId,item.sha256]);
   return one({epoch_id:epoch,rating_revision:revision,...aggregate()});
  }
  if(sql.includes('SELECT * FROM p22_stage26.admin_rating_events'))return one(events.get(JSON.stringify(args)));
  if(sql.includes('SELECT p.*,e.opened_ms')){
   assert.match(sql,/FOR UPDATE OF p/);
   return one(args[3]===epoch?{author_uid:author,opened_ms:now-60000}:null);
  }
  if(sql.includes('INSERT INTO p22_stage26.admin_rate'))return one({attempts:1});
  if(sql.includes('FROM p22_stage26.admin_rating_votes')&&sql.includes('count(*)'))return one(aggregate());
  if(sql.includes('INSERT INTO p22_stage26.admin_rating_events')){
   const row={uid:args[0],event_id:args[1],fingerprint:args[2],received_ms:args[7]};
   events.set(JSON.stringify(args.slice(0,2)),row);return one(row);
  }
  if(sql.includes('INSERT INTO p22_stage26.admin_rating_votes')){
   const key=JSON.stringify(args.slice(0,4)),old=votes.get(key);
   const v={dimension:args[2],id:args[4],completed:args[5],value:args[6]};
   if(!old||old.completed<v.completed||old.completed===v.completed&&old.id<v.id)votes.set(key,v);
   return one(null);
  }
  if(sql.includes('UPDATE p22_stage26.admin_programs SET rating_revision=rating_revision+1')){
   revision++;return one(null);
  }
  throw Error('UNEXPECTED_TEST_SQL: '+sql);
 }};
 const repository={r1:{},clock:()=>now/1000,transaction:fn=>fn(db),
  catalogSnapshot:async()=>snapshot,session:async()=>authority?{
   sid:claims.sid,uid:claims.sub,iid:claims.iid,role:'CLIENT',roleVersion:1,
   revoked:false,expiresAt:now/1000+60,scopes:[scope]}:null};
 const adapter=new AdminEvents(repository,Buffer.alloc(32,1));
 const admin=new AdminV1(repository,{key:Buffer.alloc(32,1),eventsEnabled:true});
 const request=(id,score,extra={})=>({eventId:id,target:{...q,ratingEpochId:epoch},
  completedAt:now,outcome:'COMPLETED',answers:{immersion:null,comfort:null,result:null,overall:score},...extra});
 return {q,epoch,db,repository,claims,adapter,admin,request,
  actor:uid=>({uid,role:'CLIENT'}),revision:()=>revision,reads:()=>reads,
  deny:v=>{denial=v;},authority:v=>{authority=v;},author:v=>{author=v;},
  broken:v=>{brokenMeta=v;}};
}

test('CA C1a §26.3 existing read v1/v2, coherent revision, accepted aggregate changes and replay',async()=>{
 const f=ratingFixture26(),v2={...f.q,acceptSchemaVersion:2};
 const read=q=>f.admin.handle(f.claims,'rating',q);
 const zero=await read(v2);assert.equal(zero.rating.state,'NO_RATINGS');
 const event=f.request('vote1',5);
 const first=await f.adapter.ingestRating(f.db,f.actor('u1'),event);
 assert.equal(f.revision(),2);
 const one=await read(v2),old=await read(f.q);
 assert.equal(one.rating.count,1);assert.equal(one.rating.scoreSum,5);
 assert.equal(one.rating.detailState,'SUPPRESSED');
 assert.equal(one.rating.distribution,null);assert.equal(one.rating.cohorts,null);
 assert.equal(one.ratingHash,digest(one.rating));
 assert.deepEqual(old.rating,{schemaVersion:1,scope:'client:public',programId:f.q.programId,
  ratingEpochId:f.epoch,ratingRevision:2,state:'INSUFFICIENT'});
 assert.deepEqual(await f.adapter.ingestRating(f.db,f.actor('u1'),event),first);
 assert.equal(f.revision(),2);
 await f.adapter.ingestRating(f.db,f.actor('u1'),f.request('vote2',5));
 assert.equal(f.revision(),2);
 for(let i=2;i<=4;i++)await f.adapter.ingestRating(f.db,f.actor('u'+i),f.request('vote'+i,4));
 const four=await read(v2);
 assert.equal(four.rating.count,4);assert.equal(four.rating.scoreSum,17);
 assert.equal(four.rating.ratingRevision,5);assert.equal(f.revision(),5);
 assert.deepEqual(await read(v2),four);
 assert.equal((await read(f.q)).rating.state,'INSUFFICIENT');
 assert.equal(f.reads(),6); // one aggregate/revision read per successful request
});

test('CA C1a §26.3 exact route shape/current pin and authority denial, no legacy v2 fallback',async()=>{
 const f=ratingFixture26(),v2={...f.q,acceptSchemaVersion:2};
 const read=q=>f.admin.handle(f.claims,'rating',q);
 for(const q of [{...f.q,acceptSchemaVersion:1},{...v2,acceptSchemaVersion:3},{...v2,role:'OWNER'}]){
  await assert.rejects(read(q),/RATING_LOOKUP_INVALID/);
 }
 await assert.rejects(read({...v2,contentId:'other'}),/RATING_NOT_AVAILABLE/);
 await assert.rejects(read({...v2,programId:'other'}),/RATING_NOT_AVAILABLE/);
 f.broken(true);await assert.rejects(read(v2),/RATING_NOT_AVAILABLE/);f.broken(false);
 for(const deny of ['SNAPSHOT','ROOT','BLOB']){
  f.deny(deny);await assert.rejects(read(v2),/IAM_CONTENT_SECURITY_DENIED/);
 }
 f.deny(null);f.repository.r1=null;await assert.rejects(read(v2),/RATING_NOT_AVAILABLE/);
 assert.equal((await read(f.q)).rating.schemaVersion,1);
 f.repository.r1={};f.authority(false);await assert.rejects(read(v2),/SESSION_REVOKED/);
 assert.equal(f.revision(),1);
 const event=f.request('x',5);
 await assert.rejects(f.adapter.ingestRating(f.db,{uid:'other',role:'ADMIN'},event),/RATING_NOT_INDEPENDENT/);
 f.author('other');
 await assert.rejects(f.adapter.ingestRating(f.db,f.actor('other'),event),/RATING_NOT_INDEPENDENT/);
 f.author('author');
 await assert.rejects(f.adapter.ingestRating(f.db,f.actor('other'),{...event,target:{...event.target,ratingEpochId:'wrong'}}),/RATING_INSTALL_EVIDENCE_REQUIRED/);
 assert.equal(f.revision(),1);
});

/* C-B §28 test sources. These fixtures assert storage/graph contracts only;
 * they do not prove PostgreSQL isolation, IAM, provider custody or runtime. */
import {capsuleClosure,capsuleProjectionFacts,catalogProjectionFacts} from '../core/capsule_models.mjs';
import {buildCatalogProjectionV2,verifyCatalogProjectionCompleteV2,catalogProjectionCompanion,
 verifyCatalogProjectionRows,catalogProjectionHeadV2} from '../core/contracts.mjs';
import {PostgresRepository} from '../adapters/postgres.mjs';
import {inspectMeta,blobFile} from '../core/capsule_meta_v2.mjs';
import {mediaIndex} from '../adapters/backup_service.mjs';
import {insertCompletionOrigin,commitCompletion,readCompletionFacts,verifyCompletionReceiptRows}
 from '../adapters/admin_facts.mjs';

const cbDate='2026-12-06T10:00:00.000Z';
const cbManifest=()=>{
 const track={id:'a',title:'A',filePath:'capsule://'+audio.sha256,durationMs:1000,format:'mp3',
  createdAt:cbDate,category:'preparation',fileSizeBytes:audio.byteLength,section:'general',tags:'[]',
  origin:'supplied',contentHash:audio.sha256,baseRevision:1};
 const steps=['s1','s2'].map(id=>({id,kind:'audio',title:'A',audioAssetId:'a'}));
 const template={id:'p',name:'P',description:'',plan:{steps},version:1,isDefault:false,
  createdAt:cbDate,updatedAt:cbDate};
 const records=Object.fromEntries(['audio_assets','module_definitions','session_templates','current_draft',
  'session_runs','run_events','history_attachments','app_counters','diary_author','diary_public','diary_removed',
  'content_revisions'].map(k=>[k,[]]));
 records.audio_assets=[track];records.session_templates=[{id:'p',payload:JSON.stringify(template)}];
 const identity={format:'sulfi-capsule',schema:1,databaseSchema:9,scope:'template',records,
  dependencies:['a'],catalogOrigins:[],originalTitle:'P',exportedAt:cbDate,
  files:[{path:'blobs/'+audio.sha256,sha256:audio.sha256,bytes:audio.byteLength}]};
 return {...identity,id:digest(identity)};
};
test('CB-P22-1: same original closure and roots; projection preserves repeated ordered steps',()=>{
 const m=cbManifest(),old=capsuleClosure(m,new Map([[audio.sha256,audio.byteLength]]));
 const next=capsuleProjectionFacts(m,[audio]);
 assert.deepEqual({roots:next.roots,closureHash:next.closureHash},old);
 // Independent old capsule preimage: original track identity and deduplicated
 // template dependency, not the new ordered projection graph.
 const tk=digest({type:'track',logicalId:'a',payload:m.records.audio_assets[0],
  dependencies:[],parent:null,declaredVersion:1});
 const trackKey={type:'track',logicalId:'a',revision:tk,digest:tk};
 const normalized={id:'p',origin:'personal',baseRevision:1,author:null,name:'P',description:'',
  plan:{steps:['s1','s2'].map(id=>({id,kind:'audio',title:'A',audioAssetId:'a',
   groupId:null,description:'',delayBeforeSeconds:0,durationMs:null})),groups:[],exitStepId:null},
  version:1,isDefault:false,createdAt:cbDate,updatedAt:cbDate};
 const pk=digest({type:'template',logicalId:'p',payload:normalized,
  dependencies:[trackKey],parent:null,declaredVersion:1});
 const programKey={type:'template',logicalId:'p',revision:pk,digest:pk};
 const oldGraph={nodes:[{key:trackKey,dependencies:[]},{key:programKey,dependencies:[trackKey]}]
  .sort((a,b)=>a.key.digest<b.key.digest?-1:a.key.digest>b.key.digest?1:0),
  blobs:[{sha256:audio.sha256,byteLength:audio.byteLength}]};
 assert.equal(old.closureHash,digest(oldGraph));
 assert.deepEqual(old.roots,[programKey]);
 assert.equal(next.nodes.find(n=>n.ref.type==='program').dependencies.length,2);
 assert.deepEqual(next.nodes.find(n=>n.ref.type==='program').dependencies[0],
  next.nodes.find(n=>n.ref.type==='program').dependencies[1]);
 assert.throws(()=>capsuleProjectionFacts(m,[{...audio,mime:'audio/wav'}]));
 const wrong=cbManifest();wrong.records.audio_assets=[];
 assert.throws(()=>capsuleProjectionFacts(wrong,[audio]));
});
const cbCard=(ref,coverSha256=null)=>({title:'Fixture '+ref.logicalId,annotation:'',description:'',
 durationMs:null,durationEstimate:false,coverSha256,type:ref.type,categoryIds:[],
 provenance:'fixture',visibility:'fixture'});
function cbProjection(){
 const manifest=cbManifest(),f=capsuleProjectionFacts(manifest,[audio]),root=f.roots[0];
 const {payload:meta}=inspectMeta('client:public','capsule',{title:'P',manifest,files:[audio]});
 const item={contentId:'capsule',revisionId:root.revision,sha256:digest(meta),title:'P',dependencies:[],
  capsuleV2:{closureHash:meta.closureHash,roots:meta.roots}};
 const base={schemaVersion:1,scope:'client:public',catalogRevision:1,createdAt:cbDate,items:[item]};
 const baseHead={schemaVersion:1,scope:base.scope,catalogRevision:1,createdAt:cbDate,
  snapshotId:'sha256-'+digest(base),snapshotHash:digest(base)};
 const facts=catalogProjectionFacts(base,new Map([['capsule',meta]]));
 const cards=facts.nodes.map(n=>({ref:n.ref,card:cbCard(n.ref,n.ref.type==='program'?cover.sha256:null)}));
 const next=buildCatalogProjectionV2(baseHead,base,facts,{cards,categories:[],coverFiles:[cover]});
 const baseRow={id:baseHead.snapshotId,scope:base.scope,sha:baseHead.snapshotHash,payload:base};
 const row={id:next.head.snapshotId,scope:base.scope,sha:next.head.snapshotHash,payload:next.snapshot};
 const receipt=catalogProjectionCompanion(baseHead,next.head);
 return {manifest,meta,item,base,baseHead,facts,cards,next,baseRow,row,receipt};
}
test('CB-P22-1: full graph hashes and exact companion; unreachable files and collisions fail',()=>{
 const x=cbProjection();
 assert.deepEqual(verifyCatalogProjectionRows(x.baseHead,x.baseRow,x.receipt,x.row),x.next);
 assert.throws(()=>verifyCatalogProjectionRows(x.baseHead,x.baseRow,{...x.receipt,fingerprint:hash('2')},x.row));
 const orphan={...x.next.snapshot,files:[...x.next.snapshot.files,{...cover,sha256:hash('d')}]};
 assert.throws(()=>verifyCatalogProjectionCompleteV2(x.baseHead,x.base,catalogProjectionHeadV2(orphan),orphan));
 const bad={...x.next.snapshot,nodes:x.next.snapshot.nodes.map(n=>({...n,subgraphHash:hash('0')}))};
 assert.throws(()=>verifyCatalogProjectionCompleteV2(x.baseHead,x.base,catalogProjectionHeadV2(bad),bad));
 assert.throws(()=>buildCatalogProjectionV2(x.baseHead,x.base,x.facts,{cards:x.cards.slice(1),categories:[],coverFiles:[cover]}));
 const legacy={...x.base,items:[{...x.item,capsuleV2:undefined}]};
 assert.throws(()=>catalogProjectionFacts(legacy,new Map()));
});
test('CB-P22-1: canonical v1-only archive remains compatible; orphan companion rejected',()=>{
 const x=cbProjection();
 const tables={snapshots:[],receipts:[]};
 assert.deepEqual(mediaIndex({tables}),[]);
 assert.throws(()=>mediaIndex({tables:{...tables,snapshots:[JSON.stringify(x.row)]}}));
 assert.throws(()=>mediaIndex({tables:{...tables,receipts:[JSON.stringify(x.receipt)]}}));
});

const completionFixture=(runId='r1',eventId='e1')=>{
 const context={courseId:'course',courseRevisionId:hash('a'),stepId:'step',programId:'program',
  programPin:{contentId:'capsule',revisionId:hash('b'),sha256:hash('c'),closureHash:hash('d')},
  runId,installReceiptId:'v2-installed:'+hash('f')};
 const contextDigest=digest(context),admittedAt=1796551000000,receivedAt=admittedAt+1000;
 const verifiedOrigin={schemaVersion:1,uid:'u',iid:'i',product:'CLIENT',trustRevision:1,
  userGeneration:1,installationGeneration:1,keyVersion:1,scope:'client:public',
  baseSnapshotId:'sha256-'+hash('1'),operationId:'p22-v2-op',planHash:hash('2'),
  ...context,contextDigest,admittedAt};
 const body={eventId,...context,contextDigest,completedAt:admittedAt+500,outcome:'COMPLETED'};
 return {verifiedOrigin,body,receivedAt};
};
function cbReceiptDB(){
 const rows=new Map();
 const db={async query(sql,args){
  if(sql.startsWith('INSERT INTO p22_stage26.receipts')){
   const [key,fingerprint,payload]=args;
   if(!rows.has(key))rows.set(key,{key,fingerprint,payload:structuredClone(payload)});
   return {rows:[]};
  }
  if(sql.includes('key=ANY'))return {rows:args[0].map(k=>rows.get(k)).filter(Boolean)};
  if(sql.includes('WHERE key=$1'))return {rows:rows.has(args[0])?[rows.get(args[0])]:[]};
  throw Error('unexpected fixture SQL '+sql);
 }};
 const tx=async fn=>{const before=structuredClone(rows);try{return await fn(db);}catch(e){
  rows.clear();for(const [k,v] of before)rows.set(k,v);throw e;}};
 return {db,rows,tx};
}
test('CB-P22-2: immutable origin replay, event replay, run conflict and first fact retained',async()=>{
 const x=completionFixture(),y=completionFixture('r2','e2'),f=cbReceiptDB();
 await assert.rejects(f.tx(db=>commitCompletion(db,x.verifiedOrigin,x.body,x.receivedAt)));
 const a=await f.tx(db=>insertCompletionOrigin(db,x.verifiedOrigin));
 const replay=await f.tx(db=>insertCompletionOrigin(db,{...x.verifiedOrigin,admittedAt:x.receivedAt}));
 assert.deepEqual(a,replay);
 const r=await f.tx(db=>commitCompletion(db,a.origin,x.body,x.receivedAt));
 assert.deepEqual(await f.tx(db=>commitCompletion(db,a.origin,x.body,x.receivedAt+100)),r);
 await assert.rejects(f.tx(db=>commitCompletion(db,a.origin,{...x.body,eventId:'changed'},x.receivedAt)));
 await assert.rejects(f.tx(db=>commitCompletion(db,a.origin,{...x.body,completedAt:x.body.completedAt+1},x.receivedAt)));
 const b=await f.tx(db=>insertCompletionOrigin(db,y.verifiedOrigin));
 await f.tx(db=>commitCompletion(db,b.origin,y.body,y.receivedAt));
 const facts=[...f.rows.values()].filter(row=>row.key.startsWith('completion-fact:'));
 assert.equal(facts.length,1);assert.equal(facts[0].payload.firstEventId,'e1');
 assert.equal(verifyCompletionReceiptRows([...f.rows.values()]),true);
 const read=await readCompletionFacts(f.db,{uid:'u',courseId:'course',courseRevisionId:hash('a'),
  programs:[{stepId:'step',programId:'program'},{stepId:'next',programId:'other'}],priorProgramOrders:[['program']]});
 assert.deepEqual(read.completedProgramIds,['program']);assert.equal(read.firstUncompletedStepId,'next');
 const removed=await readCompletionFacts(f.db,{uid:'u',courseId:'course',courseRevisionId:hash('b'),
  programs:[{stepId:'next',programId:'other'}],priorProgramOrders:[['program','other']]});
 assert.equal(removed.state,'HOLD');assert.equal(removed.firstUncompletedStepId,null);
});
test('CB-P22-2: archive rejects orphan claims/tampered event; accepted fact independent of plan table',async()=>{
 const x=completionFixture(),f=cbReceiptDB();
 await f.tx(db=>insertCompletionOrigin(db,x.verifiedOrigin));
 await f.tx(db=>commitCompletion(db,x.verifiedOrigin,x.body,x.receivedAt));
 const rows=[...f.rows.values()];
 const archive={tables:{snapshots:[],receipts:rows.map(r=>JSON.stringify(r)),v2_plans:[]}};
 assert.deepEqual(mediaIndex(archive),[]);
 assert.throws(()=>verifyCompletionReceiptRows(rows.filter(r=>!r.key.startsWith('completion-run:'))));
 const tampered=structuredClone(rows);tampered.find(r=>r.key.startsWith('completion:')).payload.completedAt++;
 assert.throws(()=>verifyCompletionReceiptRows(tampered));
});

function cbArchiveFixture(x){
 const meta={scope:x.base.scope,content_id:x.item.contentId,revision_id:x.item.revisionId,
  sha256:x.item.sha256,closure_hash:x.meta.closureHash,payload:x.meta};
 const alias=blobFile(audio);
 const published=[{content_id:alias.contentId,revision_id:alias.revisionId,sha256:audio.sha256,
  byte_length:audio.byteLength,mime:audio.mime,drive_file_id:'registered-audio'},
  {content_id:'cover-source',revision_id:'cover-revision',sha256:cover.sha256,
   byte_length:cover.byteLength,mime:cover.mime,drive_file_id:'registered-cover'}];
 const refs=[{scope:meta.scope,content_id:meta.content_id,revision_id:meta.revision_id,
  sha256:audio.sha256,byte_length:audio.byteLength}];
 const blobs=[{scope:meta.scope,sha256:audio.sha256,byte_length:audio.byteLength,mime:audio.mime,lease:null}];
 return {meta,published,refs,blobs,tables:{
  published_media:published.map(JSON.stringify),v2_meta:[JSON.stringify(meta)],
  v2_blob_refs:refs.map(JSON.stringify),v2_blobs:blobs.map(JSON.stringify),
  snapshots:[x.baseRow,x.row].map(JSON.stringify),receipts:[JSON.stringify(x.receipt)]}};
}
test('CB-P22-1: archive binds exact registered audio and cover, and permits v1-only history',()=>{
 const x=cbProjection(),a=cbArchiveFixture(x);
 assert.deepEqual(mediaIndex({tables:a.tables}).map(f=>f.sha256),[audio.sha256,cover.sha256]);
 const old={...a.tables,snapshots:[JSON.stringify(x.baseRow)],receipts:[]};
 assert.equal(mediaIndex({tables:old}).length,2);
 assert.throws(()=>mediaIndex({tables:{...a.tables,published_media:[JSON.stringify(a.published[0])]}}));
 const changed=structuredClone(x.receipt);changed.fingerprint=hash('f');
 assert.throws(()=>mediaIndex({tables:{...a.tables,receipts:[JSON.stringify(changed)]}}));
 assert.throws(()=>mediaIndex({tables:{...a.tables,v2_blob_refs:[]}}));
});

function cbCatalogDB(x,{collision=false}={}){
 const a=cbArchiveFixture(x),one=row=>({rows:row?[row]:[]});
 let state={head:null,snapshots:new Map(),receipts:new Map(),outbox:[]},before;
 if(collision)state.receipts.set(x.receipt.key,{...x.receipt,fingerprint:hash('f')});
 const db={release(){},async query(sql,args=[]){
  if(sql.startsWith('BEGIN')){before=structuredClone(state);return one();}
  if(sql==='COMMIT'){before=null;return one();}
  if(sql==='ROLLBACK'){if(before)state=before;before=null;return one();}
  if(sql.includes('FROM p22_stage26.heads'))return one(state.head);
  if(sql.includes('FROM p22_stage26.v2_meta'))return one(a.meta);
  if(sql.includes('FROM p22_stage26.v2_blob_refs'))return {rows:a.refs.map(r=>({...r,mime:audio.mime,
   blob_length:r.byte_length,lease:null}))};
  if(sql.includes('SELECT drive_file_id FROM p22_stage26.published_media'))
   return one(a.published.find(r=>r.content_id===args[0]&&r.revision_id===args[1]&&
    r.sha256===args[2]&&r.byte_length===args[3]&&r.mime===args[4]));
  if(sql.includes('FROM p22_stage26.published_media'))
   return {rows:a.published.filter(r=>r.sha256===args[0])};
  if(sql.startsWith('INSERT INTO p22_stage26.snapshots')){
   const [id,scope,sha,payload]=args;
   if(!state.snapshots.has(id))state.snapshots.set(id,{id,scope,sha,payload});
   return one();
  }
  if(sql.includes('FROM p22_stage26.snapshots'))return one(state.snapshots.get(args[0]));
  if(sql.startsWith('INSERT INTO p22_stage26.heads')){
   state.head={version:args[1],payload:args[3]};return one();
  }
  if(sql.startsWith('INSERT INTO p22_stage26.outbox')){state.outbox.push(args);return one();}
  if(sql.startsWith('INSERT INTO p22_stage26.receipts')){
   const [key,fingerprint,payload]=args;
   if(!state.receipts.has(key))state.receipts.set(key,{key,fingerprint,payload});
   return one();
  }
  if(sql.includes('FROM p22_stage26.receipts'))return one(state.receipts.get(args[0]));
  throw Error('unexpected catalog fixture SQL '+sql);
 }};
 const repo=new PostgresRepository({connect:async()=>db});
 return {repo,getState:()=>state};
}
test('CB-P22-1: one canonical mutation, exact companion readback; collision rolls back entire caller transaction',async()=>{
 const x=cbProjection(),args={expectedBaseHead:null,cards:x.cards,categories:[],coverFiles:[cover]};
 const f=cbCatalogDB(x);
 const result=await f.repo.transaction(c=>f.repo.commitCatalogSnapshotWithProjection(c,x.base,args));
 assert.deepEqual(result,{baseHead:x.baseHead,head:x.next.head});
 assert.equal(f.getState().snapshots.size,2);
 assert.equal(f.getState().receipts.size,1);
 assert.equal(f.getState().outbox.length,1);
 assert.deepEqual(await f.repo.transaction(c=>f.repo.readCatalogProjectionCompanion(c,x.baseHead)),x.next);
 const blocked=cbCatalogDB(x,{collision:true});
 await assert.rejects(blocked.repo.transaction(c=>blocked.repo.commitCatalogSnapshotWithProjection(c,x.base,args)));
 assert.equal(blocked.getState().head,null);
 assert.equal(blocked.getState().snapshots.size,0);
 assert.equal(blocked.getState().outbox.length,0);
 assert.equal(blocked.getState().receipts.get(x.receipt.key).fingerprint,hash('f'));
});
test('CB-P22-2: competing valid runs preserve exactly one first fact under unique receipt keys',async()=>{
 // Interleaved fake SQL calls cover the ON CONFLICT/readback path. Actual
 // PostgreSQL isolation and serialization-retry behavior remain NOT_RUN.
 const x=completionFixture('r1','e1'),y=completionFixture('r2','e2'),f=cbReceiptDB();
 await insertCompletionOrigin(f.db,x.verifiedOrigin);await insertCompletionOrigin(f.db,y.verifiedOrigin);
 const receipts=await Promise.all([commitCompletion(f.db,x.verifiedOrigin,x.body,x.receivedAt),
  commitCompletion(f.db,y.verifiedOrigin,y.body,y.receivedAt+1)]);
 assert.equal(new Set(receipts.map(r=>r.receiptId)).size,2);
 const facts=[...f.rows.values()].filter(row=>row.key.startsWith('completion-fact:'));
 assert.equal(facts.length,1);assert.ok(['e1','e2'].includes(facts[0].payload.firstEventId));
 assert.equal(verifyCompletionReceiptRows([...f.rows.values()]),true);
});

/* D1-P COMPATIBLE_WITH_REQUIRED_DELTA: focused archive negatives only.
 * Reuse the existing CB-P22 helpers and fixtures. No live restore, auth or
 * storage proof is implied by these source assertions. */
test('CB-P22 D1-P: historical companion uses immutable historical base, not newer HEAD',()=>{
 const x=cbProjection(),a=cbArchiveFixture(x);
 const newer={...x.base,catalogRevision:2,createdAt:'2026-12-06T11:00:00.000Z'};
 const newerHash=digest(newer),newerId='sha256-'+newerHash;
 const newerRow={id:newerId,scope:newer.scope,sha:newerHash,payload:newer};
 const newerHead={schemaVersion:1,scope:newer.scope,catalogRevision:2,
  createdAt:newer.createdAt,snapshotId:newerId,snapshotHash:newerHash};
 const historical={...a.tables,snapshots:[...a.tables.snapshots,JSON.stringify(newerRow)],
  heads:[JSON.stringify({scope:newer.scope,version:2,payload:newerHead})]};
 assert.deepEqual(mediaIndex({tables:historical}).map(f=>f.sha256),[audio.sha256,cover.sha256]);
 assert.throws(()=>mediaIndex({tables:{...historical,
  snapshots:[JSON.stringify(x.row),JSON.stringify(newerRow)]}}));
 assert.throws(()=>mediaIndex({tables:{...historical,
  snapshots:[...historical.snapshots,JSON.stringify(x.baseRow)]}}));
 const wrongScope={...x.baseRow,scope:'wrong:scope'};
 assert.throws(()=>mediaIndex({tables:{...historical,
  snapshots:[JSON.stringify(wrongScope),JSON.stringify(x.row),JSON.stringify(newerRow)]}}));
 // Unknown versions are not silently classified as v1.
 const unknown={...newer,schemaVersion:3},h=digest(unknown);
 assert.throws(()=>mediaIndex({tables:{...historical,snapshots:[...historical.snapshots,
  JSON.stringify({id:'sha256-'+h,scope:unknown.scope,sha:h,payload:unknown})]}}));
});
test('CB-P22 D1-P: ambiguous immutable media/META/blob identity and descriptor conflicts fail',()=>{
 const x=cbProjection(),a=cbArchiveFixture(x);
 for(const name of ['published_media','v2_meta','v2_blobs']){
  assert.throws(()=>mediaIndex({tables:{...a.tables,[name]:[...a.tables[name],a.tables[name][0]]}}));
 }
 const conflicting={...a.published[1],content_id:'another-cover',byte_length:cover.byteLength+1};
 assert.throws(()=>mediaIndex({tables:{...a.tables,
  published_media:[...a.tables.published_media,JSON.stringify(conflicting)]}}));
 // Legitimate distinct registered source of the same immutable bytes is
 // not an orphan or a reason to purge other registered media.
 const alias={...a.published[1],content_id:'another-cover'};
 assert.deepEqual(mediaIndex({tables:{...a.tables,
  published_media:[...a.tables.published_media,JSON.stringify(alias)]}})
  .map(f=>f.sha256),[audio.sha256,cover.sha256]);
});
test('CB-P22 D1-P: pending origin, accepted first fact and canonical event preimage in one archive',async()=>{
 const x=completionFixture('r1','e1'),y=completionFixture('r2','e2'),
  pending=completionFixture('pending','unused'),f=cbReceiptDB();
 await f.tx(db=>insertCompletionOrigin(db,x.verifiedOrigin));
 await f.tx(db=>commitCompletion(db,x.verifiedOrigin,x.body,x.receivedAt));
 await f.tx(db=>insertCompletionOrigin(db,y.verifiedOrigin));
 await f.tx(db=>commitCompletion(db,y.verifiedOrigin,y.body,y.receivedAt+1));
 await f.tx(db=>insertCompletionOrigin(db,pending.verifiedOrigin));
 const rows=[...f.rows.values()];
 const archiveOf=r=>({tables:{snapshots:[],receipts:r.map(v=>JSON.stringify(v)),v2_plans:[]}});
 // Pending origin has no completion/run/fact requirement; historical accepted
 // facts survive independently of the absent or cancelled original plans.
 assert.deepEqual(mediaIndex(archiveOf(rows)),[]);
 assert.deepEqual(mediaIndex(archiveOf(rows.filter(r=>r.payload.runId==='pending'))),[]);
 const fact=rows.find(r=>r.key.startsWith('completion-fact:'));
 assert.equal(fact.payload.firstEventId,'e1');
 for(const prefix of ['completion:','completion-run:','completion-fact:']){
  const missing=rows.find(r=>r.key.startsWith(prefix));
  assert.throws(()=>mediaIndex(archiveOf(rows.filter(r=>r.key!==missing.key))));
 }
 const originRow=rows.find(r=>r.key.startsWith('completion-origin:')&&r.payload.runId==='r1');
 assert.throws(()=>mediaIndex(archiveOf(rows.filter(r=>r.key!==originRow.key))));
 for(const field of ['completedAt','outcome']){
  const bad=structuredClone(rows),event=bad.find(r=>r.key.startsWith('completion:'));
  event.payload[field]=field==='completedAt'?event.payload.completedAt+1:'INTERRUPTED';
  assert.throws(()=>mediaIndex(archiveOf(bad)));
 }
 const wrongRun=structuredClone(rows),run=wrongRun.find(r=>r.key.startsWith('completion-run:'));
 run.payload.uid='another-user';
 assert.throws(()=>mediaIndex(archiveOf(wrongRun)));
 const wrongFact=structuredClone(rows),ff=wrongFact.find(r=>r.key.startsWith('completion-fact:'));
 ff.payload.firstEventId='e2';ff.fingerprint=digest(ff.payload);
 assert.throws(()=>mediaIndex(archiveOf(wrongFact)));
});

import {parseProjectionMetadataEdit,projectionMetadataSource,projectionRefKey} from '../core/catalog_metadata.mjs';
test('C-B/A: canonical coordinator retains v1 before seed and never drops a prior companion',async()=>{
 const x=cbProjection(),next={...x.base,catalogRevision:2};
 const old={version:1,payload:x.baseHead};
 let historic=false;
 const db={async query(sql){
  if(sql.includes("payload->>'schemaVersion'"))return {rows:historic?[{}]:[]};
  assert.match(sql,/heads.*FOR UPDATE/);return {rows:[old]};
 }};
 const calls=[];
 const repository={
  async readCatalogProjectionCompanion(){return null;},
  async commitCatalogSnapshot(c,s){calls.push('v1');return {s};},
 };
 const commit=PostgresRepository.prototype.commitCatalogMutation;
 assert.deepEqual(await commit.call(repository,db,next,x.baseHead),{s:next});
 historic=true;
 await assert.rejects(commit.call(repository,db,next,x.baseHead));
 repository.readCatalogProjectionCompanion=async()=>x.next;
 await assert.rejects(commit.call(repository,db,next,x.baseHead));
 repository.assertCatalogProjectionWriter=async()=>{calls.push('authority');};
 repository.catalogSnapshot=async()=>x.base;
 repository.catalogProjectionSources=async()=>x.facts;
 repository.commitCatalogSnapshotWithProjection=async(c,s,args)=>{
  calls.push('companion');assert.deepEqual(args.expectedBaseHead,x.baseHead);
  assert.deepEqual(args.cards,x.cards);return {baseHead:{s}};
 };
 assert.deepEqual(await commit.call(repository,db,next,x.baseHead),{s:next});
 assert.deepEqual(calls,['v1','authority','companion']);
 await assert.rejects(commit.call(repository,db,next,null));
});
test('C-B/A: exact prior card source, immutable graph and explicit category dictionary',()=>{
 const x=cbProjection(),source=projectionMetadataSource(x.base,x.base,x.facts,x.next.snapshot);
 assert.deepEqual(source.cards,x.cards);
 assert.deepEqual(source.coverFiles,[cover]);
 assert.throws(()=>projectionMetadataSource(x.base,x.base,x.facts,null));
 const extra={...x.facts,nodes:[...x.facts.nodes,{...x.facts.nodes[0],
  ref:{...x.facts.nodes[0].ref,revisionId:'other'}}]};
 assert.throws(()=>projectionMetadataSource(x.base,x.base,extra,x.next.snapshot));
 const edit={schemaVersion:2,scope:x.base.scope,expectedCatalogRevision:1,
  expectedSnapshotId:x.baseHead.snapshotId,expectedProjectionId:x.next.head.snapshotId,
  categories:[{id:'cat',name:'Category',order:0}],cards:x.cards,coverBindings:[]};
 // Existing root card title and categories must correspond to canonical v1.
 const root=x.facts.items[0].node;
 edit.cards=x.cards.map(v=>projectionRefKey(v.ref)===projectionRefKey(root)?
  {...v,card:{...v.card,title:x.item.title,categoryIds:x.item.categoryIds??[]}}:v);
 assert.equal(parseProjectionMetadataEdit(edit,false),edit);
 assert.equal(projectionMetadataSource(x.base,x.base,x.facts,x.next.snapshot,edit).categories[0].id,'cat');
 const bad=structuredClone(edit);bad.cards[0].card.provenance='unverified';
 assert.throws(()=>projectionMetadataSource(x.base,x.base,x.facts,x.next.snapshot,bad));
 assert.throws(()=>parseProjectionMetadataEdit({...edit,acceptSchemaVersion:2},false));
});
test('C-B/A: changed cover cannot use same-hash guess or omit exact verified binding',()=>{
 const x=cbProjection(),root=x.facts.items[0].node,k=projectionRefKey(root),
  descriptor={...cover,sha256:hash('d')};
 const cards=x.cards.map(v=>projectionRefKey(v.ref)===k?
  {...v,card:{...v.card,title:x.item.title,categoryIds:x.item.categoryIds??[],coverSha256:descriptor.sha256}}:v);
 const edit={categories:[],cards};
 assert.throws(()=>projectionMetadataSource(x.base,x.base,x.facts,x.next.snapshot,edit));
 const source=projectionMetadataSource(x.base,x.base,x.facts,x.next.snapshot,edit,new Map([[k,descriptor]]));
 assert.ok(source.coverFiles.some(f=>f.sha256===descriptor.sha256));
 assert.throws(()=>projectionMetadataSource(x.base,x.base,x.facts,x.next.snapshot,
  edit,new Map([[k,descriptor],['unrelated',descriptor]])));
});

test('C-B/A: cover authority requires the exact R1 upload, committed receipt, alias and current BLOB fence',async()=>{
 const actor={uid:'u',iid:'i',product:'MASTER',role:'OWNER'},operationId='cover-upload';
 const source={contentId:'cover-source',revisionId:'cover-revision',...cover};
 const manifest={schemaVersion:1,files:[source]},manifestHash=digest(manifest);
 const request={operationId,direction:'upload',manifestHash,manifest};
 const packet={direction:'upload',cancelled:false,manifest_hash:manifestHash,
  fingerprint:digest(request),manifest:request};
 const receiptId='package-media:'+digest([actor.uid,actor.iid,operationId]);
 const receipt={fingerprint:manifestHash,payload:{receiptId,operationId,manifestHash,direction:'upload',files:1,verified:true}};
 let denied=false,missing=false,wrongReceipt=false;
 const db={async query(sql,args){
  if(sql.includes('package_admissions'))return {rows:[packet]};
  if(sql.includes('FROM p22_stage26.receipts'))return {rows:[wrongReceipt?{...receipt,fingerprint:hash('e')}:receipt]};
  if(sql.includes('published_media')){
   assert.deepEqual(args,[source.contentId,source.revisionId,source.sha256,source.byteLength,source.mime]);
   return {rows:missing?[]:[{drive_file_id:'registered-cover'}]};
  }
  if(sql.includes('iam_content_denials'))return {rows:denied?[{}]:[]};
  throw Error('unexpected cover SQL');
 }};
 const repository={r1:{async assertUpload(c,a,op){
  assert.equal(c,db);assert.equal(a,actor);assert.equal(op,operationId);
  return {manifestHash,planHash:null};
 }}};
 const binding={ref:root,source,operationId,receiptId};
 const verify=PostgresRepository.prototype.assertProjectionCoverBinding;
 assert.deepEqual(await verify.call(repository,db,actor,binding),cover);
 await assert.rejects(verify.call(repository,db,{...actor,product:'CLIENT'},binding));
 await assert.rejects(verify.call(repository,db,actor,{...binding,receiptId:'package-media:'+hash('f')}));
 await assert.rejects(verify.call(repository,db,actor,{...binding,source:{...source,contentId:'other-alias'}}));
 wrongReceipt=true;await assert.rejects(verify.call(repository,db,actor,binding));wrongReceipt=false;
 missing=true;await assert.rejects(verify.call(repository,db,actor,binding));missing=false;
 denied=true;await assert.rejects(verify.call(repository,db,actor,binding));
});

import {parseProjectionEditorial,qualifiedProjectionSource} from '../core/catalog_metadata.mjs';
import {capsuleProjectionCardModels} from '../core/capsule_models.mjs';
test('C-B/A seed: derived provenance/visibility, exact canonical roots and verified model durations',()=>{
 const x=cbProjection(),models=new Map(capsuleProjectionCardModels(x.meta.manifest,x.meta.files)
  .map(v=>[projectionRefKey(v.ref),v]));
 const facts={...x.facts,cardModels:models};
 const cards=facts.nodes.map(n=>({ref:n.ref,card:{
  title:n.ref.type==='program'?x.item.title:models.get(projectionRefKey(n.ref)).title,
  annotation:'',description:'',categoryIds:[],coverSha256:null}}));
 const editorial={cards,coverBindings:[]};
 const q={schemaVersion:2,scope:x.base.scope,expectedCatalogRevision:1,
  expectedSnapshotId:x.baseHead.snapshotId,expectedProjectionId:null,categories:[],...editorial};
 assert.equal(parseProjectionMetadataEdit(q,false),q);
 const source=qualifiedProjectionSource(x.base,x.base,facts,null,editorial,[],new Map());
 assert.equal(source.cards.find(n=>n.ref.type==='program').card.provenance,'P22_PUBLISHED');
 assert.equal(source.cards.find(n=>n.ref.type==='track').card.visibility,'closure');
 assert.equal(source.cards.find(n=>n.ref.type==='track').card.durationMs,models.get(projectionRefKey(source.cards.find(n=>n.ref.type==='track').ref)).durationMs);
 const forged=structuredClone(editorial);forged.cards[0].card.visibility='public';
 assert.throws(()=>parseProjectionEditorial(forged));
 assert.throws(()=>qualifiedProjectionSource(x.base,x.base,facts,null,{...editorial,cards:cards.slice(1)},[],new Map()));
 const next=buildCatalogProjectionV2(x.baseHead,x.base,facts,source);
 assert.equal(next.snapshot.nodes.length,facts.nodes.length);
});
test('C-B/A new editorial source cannot replace an existing exact card or introduce an unrelated ref',()=>{
 const x=cbProjection(),models=new Map(capsuleProjectionCardModels(x.meta.manifest,x.meta.files)
  .map(v=>[projectionRefKey(v.ref),v]));
 const facts={...x.facts,cardModels:models},n=facts.nodes[0];
 const editorial={cards:[{ref:n.ref,card:{title:'Forged',annotation:'',description:'',categoryIds:[],coverSha256:null}}],coverBindings:[]};
 assert.throws(()=>qualifiedProjectionSource(x.base,x.base,facts,x.next.snapshot,editorial,[],new Map()));
});

import {RenewableGateway} from '../research/iam/renewable_gateway.mjs';
test('C-B/A negotiated catalog routes preserve v1, reject unknown versions and do not downgrade a v2 refusal',async()=>{
 const calls=[],claims={sub:'u'};
 const gateway=new RenewableGateway({enrollment:{},resume:{},codec:{verify:()=>claims},
  rateGate:{admit:async()=>true},catalog:{async read(actor,q){
   calls.push(q);assert.equal(actor,claims);
   if(q.acceptSchemaVersion===2)throw Object.assign(Error('PROJECTION_DISCLOSURE_REQUIRED'),{status:409});
   return {schemaVersion:1};
  }}});
 const path='/_iam/r1/catalog/head',request={method:'POST',path,bearer:'token'};
 assert.deepEqual(await gateway.handle({...request,body:{scope:'client:public'}}),
  {source:'authoritative-sql',head:{schemaVersion:1}});
 await assert.rejects(gateway.handle({...request,body:{scope:'client:public',acceptSchemaVersion:3}}),
  e=>e.code==='UNSUPPORTED_SNAPSHOT_VERSION');
 await assert.rejects(gateway.handle({...request,body:{scope:'client:public',acceptSchemaVersion:2}}),
  /PROJECTION_DISCLOSURE_REQUIRED/);
 assert.equal(calls.length,2);
});
test('C-B/A source publication fence checks canonical roots rather than arbitrary node digests',async()=>{
 const x=cbProjection(),source={coverFiles:[cover]},calls=[];
 const db={async query(sql,args){calls.push(args);return {rows:[{}]};}};
 await assert.rejects(PostgresRepository.prototype.assertProjectionPublicationPins.call({},db,
  x.base,x.baseHead,x.next.head,x.facts,source),e=>e.code==='IAM_CONTENT_SECURITY_DENIED');
 assert.deepEqual(calls[0][1],[x.item.sha256]);
 assert.deepEqual(calls[0][2],[audio.sha256,cover.sha256]);
});

import {cascadeAffectedRoots} from '../core/capsule_models.mjs';
test('C-B/B reverse closure detects exact external ancestors and never matches logical ids alone',()=>{
 const x=cbProjection(),old=capsuleProjectionFacts(x.manifest,x.meta.files);
 const selected=x.facts.items[0].node,changed={...selected,revisionId:hash('e'),sha256:hash('e')};
 const newFacts={...old,roots:[{...old.roots[0],revision:changed.revisionId,digest:changed.sha256}],
  nodes:old.nodes.map(n=>projectionRefKey(n.ref)===projectionRefKey(selected)?{...n,ref:changed}:n)};
 const course={type:'course',logicalId:'course',revisionId:hash('b'),sha256:hash('c')};
 const current={items:[...x.facts.items,{contentId:'course',node:course}],
  nodes:[...x.next.snapshot.nodes,{ref:course,dependencies:[selected],fileSha256:null}]};
 assert.deepEqual(cascadeAffectedRoots(current,'capsule',old,newFacts).map(i=>i.contentId),['capsule','course']);
 const sameLogical={...changed,revisionId:hash('1'),sha256:hash('1')};
 assert.throws(()=>cascadeAffectedRoots({...current,nodes:[...current.nodes,{ref:sameLogical,dependencies:[],fileSha256:null}]},'capsule',old,newFacts),
  e=>e.code==='V2_ACTIVE_DEPENDENT');
 assert.throws(()=>cascadeAffectedRoots(current,'capsule',old,old),e=>e.code==='V2_ACTIVE_DEPENDENT');
});
test('C-B/B carried course card cannot be used for a different logical course or arbitrary new model',()=>{
 const x=cbProjection(),n=x.facts.nodes[0];
 const facts={...x.facts,cardModels:new Map(capsuleProjectionCardModels(x.meta.manifest,x.meta.files)
  .map(v=>[projectionRefKey(v.ref),v]))};
 assert.throws(()=>qualifiedProjectionSource(x.base,x.base,facts,x.next.snapshot,{cards:[],coverBindings:[]},[],new Map(),
  new Map([[projectionRefKey(n.ref),n.ref]])));
});

import {rebuildCascadeCourses} from '../adapters/content_v2.mjs';
import {courseEntry as cascadeCourseEntry} from '../core/course.mjs';
test('C-B/B exact course cascade keeps ordered steps, logical identity and all previous immutable rows',()=>{
 const x=cbProjection(),old=x.item;
 const oldPin={contentId:old.contentId,revisionId:old.revisionId,sha256:old.sha256,closureHash:old.capsuleV2.closureHash};
 const programId=old.capsuleV2.roots[0].logicalId;
 const definition={title:'Course',annotation:'',description:'',programs:[{stepId:'one',programId,pin:oldPin}]};
 const course=cascadeCourseEntry('course',definition,[old],1,{v2:true});
 const base={...x.base,items:[old,course]},before=digest(base);
 const revision=hash('e'),replacement={...old,revisionId:revision,sha256:hash('d'),
  capsuleV2:{closureHash:hash('f'),roots:[{...old.capsuleV2.roots[0],revision,digest:revision}]}};
 const affected=[{contentId:old.contentId},{contentId:course.contentId}];
 const result=rebuildCascadeCourses(base,old,replacement,affected,2);
 assert.equal(digest(base),before);
 assert.equal(result.courses.length,1);
 const next=result.courses[0];
 assert.notEqual(next.revisionId,course.revisionId);
 assert.notEqual(next.sha256,course.sha256);
 assert.equal(next.course.programs[0].stepId,'one');
 assert.equal(next.course.programs[0].programId,programId);
 assert.deepEqual(next.course.programs[0].pin,{contentId:old.contentId,revisionId:revision,
  sha256:replacement.sha256,closureHash:replacement.capsuleV2.closureHash});
 assert.equal(result.carriedCourses.size,1);
 assert.throws(()=>rebuildCascadeCourses(base,old,replacement,[affected[0]],2),
  e=>e.code==='V2_ACTIVE_DEPENDENT');
 const other={...old,contentId:'other'};
 assert.throws(()=>rebuildCascadeCourses({...base,items:[...base.items,other]},old,replacement,
  [...affected,{contentId:'other'}],2),e=>e.code==='V2_ACTIVE_DEPENDENT');
});

import {completionRequest,completionOriginMatches} from '../adapters/admin_facts.mjs';
test('C-B/V completion routes reject claimed actor, forged context and legacy cursor',()=>{
 const context={courseId:'course',courseRevisionId:hash('c'),stepId:'one',programId:'program',
  programPin:{contentId:'capsule',revisionId:hash('d'),sha256:hash('e'),closureHash:hash('f')},
  runId:'run',installReceiptId:'v2-install:'+hash('a')};
 const q={scope:'client:public',baseSnapshotId:'sha256-'+hash('b'),...context,contextDigest:digest(context)};
 assert.equal(completionRequest('admit',q),q);
 assert.throws(()=>completionRequest('admit',{...q,uid:'claimed'}));
 assert.throws(()=>completionRequest('admit',{...q,stepId:'two'}));
 assert.throws(()=>completionRequest('read',{scope:'client:public',courseId:'course',courseRevisionId:hash('c'),cursor:1}));
 assert.ok(completionOriginMatches(q,q));
 assert.equal(completionOriginMatches(q,{...q,runId:'other'}),false);
});
import {assertCurrentCompletionOrigin} from '../research/iam/durable_download.mjs';
test('C-B/V origin fence: current tuple is independent of cancelled plans; restored generation denied',async()=>{
 const claims={sub:'u',iid:'i',sid:'s',rv:1,product:'CLIENT'};
 const origin={uid:'u',iid:'i',product:'CLIENT',trustRevision:1,userGeneration:1,installationGeneration:1,keyVersion:1,
  baseSnapshotId:'sha256-'+hash('a'),programPin:{sha256:hash('b')}};
 const pins={snapshotId:origin.baseSnapshotId,rootHash:origin.programPin.sha256,files:[hash('c')]};
 let generation=1,denied=false,quarantine=false;
 const db={async query(sql){
  if(sql.includes('iam_security_state WHERE'))return {rows:[{recovery_status:quarantine?'QUARANTINED':'READY'}]};
  if(sql.includes('FROM p22_stage26.sessions s'))return {rows:[{product:'CLIENT'}]};
  if(sql.includes('AS trust_revision'))return {rows:[{trust_revision:1,user_generation:1,installation_generation:generation,key_version:1}]};
  if(sql.includes('iam_content_denials'))return {rows:denied?[{}]:[]};
  throw Error('unexpected SQL / plan dependency');
 }};
 await assertCurrentCompletionOrigin(db,claims,origin,pins,100);
 generation=2;await assert.rejects(assertCurrentCompletionOrigin(db,claims,origin,pins,100),e=>e.code==='COMPLETION_ORIGIN_REVOKED');
 generation=1;denied=true;await assert.rejects(assertCurrentCompletionOrigin(db,claims,origin,pins,100),e=>e.code==='IAM_CONTENT_SECURITY_DENIED');
 denied=false;quarantine=true;await assert.rejects(assertCurrentCompletionOrigin(db,claims,origin,pins,100),e=>e.code==='IAM_RECOVERY_CLOSED');
});

import {ContentV2 as CompletionContentV2} from '../adapters/content_v2.mjs';
test('C-B/V admission requires exact install + course receipt + plan + binding; ingest no longer needs plan',async()=>{
 const x=cbProjection(),programId=x.item.capsuleV2.roots[0].logicalId;
 const pin={contentId:x.item.contentId,revisionId:x.item.revisionId,sha256:x.item.sha256,
  closureHash:x.item.capsuleV2.closureHash};
 const step={stepId:'one',programId,pin};
 const course=cascadeCourseEntry('course',{title:'Course',annotation:'',description:'',programs:[step]},
  [x.item],2,{v2:true});
 const base={...x.base,catalogRevision:2,items:[x.item,course]};
 const baseSnapshotId='sha256-'+digest(base);
 const actor={uid:'u',iid:'i',sid:'s',role:'CLIENT',product:'CLIENT',roleVersion:1,
  installationGeneration:1,expiresAt:9999999999,revoked:false,scopes:['client:public'],durableR1:true};
 const claims={sub:'u',iid:'i',sid:'s',rv:1,product:'CLIENT'};
 const operationId='p22-v2-'+hash('b'),courseContext={courseId:'course',courseRevisionId:course.revisionId,stepId:'one',pin};
 const plan={direction:'download',scope:base.scope,snapshotId:baseSnapshotId,operationId,pin,meta:x.meta,
  actor:['u','i',1,1],course:{...courseContext,previous:[]},missing:[],reused:x.meta.files,transfer:null};
 const planHash=digest(plan),installReceiptId='v2-install:'+digest([['u','i',1],operationId]);
 const install={source:'authoritative-sql',status:'INSTALLED',receiptId:installReceiptId,operationId,planHash,
  pin,transferReceiptId:null,localEvidence:'client-reported-atomic-commit'};
 const f=cbReceiptDB();
 f.rows.set(installReceiptId,{key:installReceiptId,fingerprint:digest({scope:base.scope,operationId,planHash,
  transferReceiptId:null,localCommit:{pin,files:x.meta.files,atomicCommit:true}}),payload:install});
 const courseKey='v2-course-installed:'+digest([['u','i',1],courseContext]);
 const courseRow={key:courseKey,fingerprint:digest(courseContext),payload:install};
 const binding={snapshot_id:baseSnapshotId,plan_operation_id:operationId,plan_hash:planHash,manifest_hash:null,
  trust_revision:1,user_generation:1,installation_generation:1,key_version:1};
 let planAllowed=true,downloads=0,now=1796551000;
 const db={async query(sql,args){
  if(sql.includes('FROM p22_stage26.snapshots'))return {rows:[{sha:digest(base),payload:base}]};
  if(sql.includes('FROM p22_stage26.v2_meta'))return {rows:[{sha256:pin.sha256,closure_hash:pin.closureHash,payload:x.meta}]};
  if(sql.includes('FROM p22_stage26.v2_blob_refs'))return {rows:x.meta.files.map(v=>({sha256:v.sha256,byte_length:v.byteLength}))};
  if(sql.includes('FROM p22_stage26.v2_plans')){
   if(!planAllowed)throw Error('cancelled plan must not be queried at ingest');
   return {rows:[{plan_hash:planHash,payload:plan,cancelled:false}]};
  }
  if(sql.includes('FROM p22_stage26.iam_download_bindings'))return {rows:[binding]};
  return f.db.query(sql,args);
 }};
 const repository={clock:()=>now,transaction:fn=>fn(db),lockedSession:async()=>actor,
  r1:{assertDownload:async()=>{downloads++;if(!planAllowed)throw Error('cancelled plan');
    return {snapshotId:baseSnapshotId,planHash,manifestHash:null};},
   completionOrigin:async(c,a,o,pins)=>{assert.equal(a,actor);assert.equal(o.iid,'i');assert.equal(pins.rootHash,pin.sha256);},
   completionRead:async()=>{throw Error('not part of fixture');}}};
 const content=new CompletionContentV2(repository,null,null);
 const context={courseId:'course',courseRevisionId:course.revisionId,stepId:'one',programId,programPin:pin,runId:'run',installReceiptId};
 const contextDigest=digest(context),q={scope:base.scope,baseSnapshotId,...context,contextDigest};
 await assert.rejects(content.completion(claims,'admit',q),e=>e.code==='COMPLETION_PROOF_REQUIRED');
 f.rows.set(courseKey,courseRow);
 const origin=await content.completion(claims,'admit',q);
 assert.equal(origin.status,'ADMITTED');
 const calls=downloads;planAllowed=false;now++;
 const event={eventId:'event',...context,contextDigest,completedAt:now*1000,outcome:'COMPLETED'};
 const accepted=await content.completion(claims,'ingest',event);
 assert.equal(accepted.eventId,'event');assert.equal(downloads,calls);
 assert.deepEqual(await content.completion(claims,'ingest',event),accepted);
});

import {courseLineageHistory,readCourseLineage} from '../adapters/admin_facts.mjs';
test('C-B/V1 incomplete history or missing receipt cannot release an authoritative prefix',async()=>{
 const x=cbProjection(),s=x.base,h=x.baseHead;
 assert.equal(courseLineageHistory([],h,'course'),null);
 const db={async query(sql){
  if(sql.includes('count(*)'))return {rows:[{n:0,bytes:0}]};
  throw Error('unbounded history read');
 }};
 assert.equal(await readCourseLineage(db,h,{contentId:'course',revisionId:hash('e')}),null);
 assert.equal(courseLineageHistory([{id:h.snapshotId,scope:s.scope,sha:h.snapshotHash,payload:s}],
  {...h,catalogRevision:2},'course'),null);
});

import {selectiveCapsuleManifest} from '../core/capsule_models.mjs';
import {childProjectionBinding,childRequest} from '../core/capsule_meta_v2.mjs';
test('C-B V3 selective child: exact track identity and no private or parent records',()=>{
 const x=cbProjection(),target=x.facts.nodes.find(n=>n.ref.type==='track').ref;
 const child=selectiveCapsuleManifest(x.meta.manifest,x.meta.files,target);
 assert.equal(child.manifest.scope,'catalog-selection');
 assert.deepEqual(child.manifest.dependencies,[]);
 assert.equal(child.manifest.records.module_definitions.length,0);
 assert.equal(child.manifest.records.session_templates.length,0);
 assert.equal(child.manifest.records.content_revisions.length,0);
 assert.equal(child.manifest.records.audio_assets.length,1);
 assert.deepEqual(child.facts.nodes.map(n=>n.ref),[target]);
 assert.deepEqual(child.files,x.meta.files);
 assert.throws(()=>selectiveCapsuleManifest(x.meta.manifest,x.meta.files,{...target,sha256:hash('e')}));
});
test('C-B V3 nested-only node cannot acquire a synthetic ROOT authorization',()=>{
 const x=cbProjection(),target=x.next.snapshot.nodes.find(n=>n.ref.type==='track');
 const pin={contentId:x.item.contentId,revisionId:x.item.revisionId,sha256:x.item.sha256,closureHash:x.item.capsuleV2.closureHash};
 const q={scope:x.base.scope,requestId:'child-one',snapshotId:x.baseHead.snapshotId,
  projectionId:x.next.head.snapshotId,parentPin:pin,node:target.ref,subgraphHash:target.subgraphHash,present:[]};
 assert.equal(childRequest(q),q);
 assert.throws(()=>childProjectionBinding(x.baseHead,x.base,x.next,x.meta,q),e=>e.code==='V2_CHILD_MAPPING_REQUIRED');
 assert.throws(()=>childRequest({...q,node:{...target.ref,type:'course'}}));
});

// FINAL-ARC source scenarios. Execution requires the separate test admission.
test('FINAL-ARC A: metadata cover binding uses retained upload, not current HEAD or active admission',()=>{
 const x=cbProjection(),a=cbArchiveFixture(x),ref=x.facts.items[0].node;
 const source={contentId:'cover-source',revisionId:'cover-revision',...cover};
 const manifest={schemaVersion:1,files:[source]},op='cover-archive-op';
 const packet={operationId:op,direction:'upload',manifestHash:digest(manifest),manifest};
 const admission={uid:'u',iid:'i',operation_id:op,role_version:1,installation_generation:1,
  direction:'upload',manifest_hash:packet.manifestHash,fingerprint:digest(packet),manifest:packet,cancelled:true};
 const key='package-media:'+digest(['u','i',op]),media={key,fingerprint:packet.manifestHash,payload:{
  receiptId:key,operationId:op,manifestHash:packet.manifestHash,direction:'upload',files:1,verified:true}};
 const metadataKey='catalog-metadata-batch:'+hash('f');
 const edit={key:metadataKey,fingerprint:hash('e'),payload:{source:'authoritative-sql',schemaVersion:2,
  receiptId:metadataKey,requestId:'edit',head:x.baseHead,projectionHead:x.next.head,
  coverBindings:[{ref,source,operationId:op,receiptId:key}]}};
 const tables={...a.tables,package_admissions:[JSON.stringify(admission)],
  receipts:[...a.tables.receipts,media,edit].map(r=>typeof r==='string'?r:JSON.stringify(r))};
 assert.equal(mediaIndex({tables}).length,2);
 assert.throws(()=>mediaIndex({tables:{...tables,package_admissions:[]}}));
 assert.throws(()=>mediaIndex({tables:{...tables,receipts:tables.receipts.filter(r=>JSON.parse(r).key!==key)}}));
 const wrong=structuredClone(edit);wrong.payload.coverBindings[0].source.revisionId='wrong';
 assert.throws(()=>mediaIndex({tables:{...tables,receipts:[...tables.receipts.slice(0,-1),JSON.stringify(wrong)]}}));
 // A-ARC: removing the marker or either v2 field cannot downgrade to legacy.
 for(const marker of [undefined,null,1,3,'2']){
  const damaged=structuredClone(edit);
  if(marker===undefined)delete damaged.payload.schemaVersion;
  else damaged.payload.schemaVersion=marker;
  assert.throws(()=>mediaIndex({tables:{...tables,receipts:[...tables.receipts.slice(0,-1),JSON.stringify(damaged)]}}),
   e=>e.code==='BACKUP_EDITORIAL_RECEIPT');
 }
 for(const field of ['projectionHead','coverBindings','head','requestId']){
  const damaged=structuredClone(edit);delete damaged.payload[field];
  assert.throws(()=>mediaIndex({tables:{...tables,receipts:[...tables.receipts.slice(0,-1),JSON.stringify(damaged)]}}),
   e=>e.code==='BACKUP_EDITORIAL_RECEIPT');
 }
 const old={...edit,payload:{source:'authoritative-sql',receiptId:metadataKey,requestId:'old',head:x.baseHead,targets:[]}};
 assert.equal(mediaIndex({tables:{...a.tables,receipts:[...a.tables.receipts,JSON.stringify(old)]}}).length,2);
});
// Shared historical fixture builders. Use real immutable META, canonical
// snapshots and companions, not synthetic model pins or mocked validators.
function arcManifest(body){
 const {id:discard,...identity}=body;
 return {...identity,id:digest(identity)};
}
function arcCapsule(contentId,title,manifest){
 const {pin,payload:meta}=inspectMeta('client:public',contentId,{title,manifest,files:[audio]});
 const item={contentId,revisionId:pin.revisionId,sha256:pin.sha256,title,dependencies:[],
  capsuleV2:{closureHash:pin.closureHash,roots:meta.roots}};
 return {pin,meta,item};
}
function arcProjection(edition,items,capsules){
 const base={schemaVersion:1,scope:'client:public',catalogRevision:edition,
  createdAt:cbDate,items};
 const snapshotHash=digest(base),baseHead={schemaVersion:1,scope:base.scope,
  catalogRevision:edition,createdAt:base.createdAt,snapshotId:'sha256-'+snapshotHash,snapshotHash};
 const facts=catalogProjectionFacts(base,new Map(capsules.map(c=>[c.pin.contentId,c.meta])));
 const roots=new Map(facts.items.map(i=>[projectionRefKey(i.node),items.find(x=>x.contentId===i.contentId)]));
 const models=new Map(capsules.flatMap(c=>capsuleProjectionCardModels(c.meta.manifest,c.meta.files))
  .map(m=>[projectionRefKey(m.ref),m]));
 const cards=facts.nodes.map(n=>{
  const key=projectionRefKey(n.ref),root=roots.get(key),model=models.get(key);
  return {ref:n.ref,card:{...cbCard(n.ref),title:root?.title??model.title,
   annotation:root?.course?.annotation??'',description:root?.course?.description??model?.description??'',
   durationMs:model?.durationMs??null,provenance:root?'P22_PUBLISHED':'P22_PUBLISHED_DEPENDENCY',
   visibility:root?'public':'closure'}};
 });
 const next=buildCatalogProjectionV2(baseHead,base,facts,{cards,categories:[],coverFiles:[]});
 const baseRow={id:baseHead.snapshotId,scope:base.scope,sha:snapshotHash,payload:base};
 const row={id:next.head.snapshotId,scope:base.scope,sha:next.head.snapshotHash,payload:next.snapshot};
 const receipt=catalogProjectionCompanion(baseHead,next.head);
 return {base,baseHead,facts,next,baseRow,row,receipt};
}
function arcTables(projections,capsules,extra={}){
 const scope='client:public',alias=blobFile(audio);
 return {
  published_media:[{content_id:alias.contentId,revision_id:alias.revisionId,sha256:audio.sha256,
   byte_length:audio.byteLength,mime:audio.mime,drive_file_id:'registered-audio'}].map(JSON.stringify),
  v2_blobs:[{scope,sha256:audio.sha256,byte_length:audio.byteLength,mime:audio.mime,lease:null}].map(JSON.stringify),
  v2_meta:capsules.map(c=>JSON.stringify({scope,content_id:c.pin.contentId,revision_id:c.pin.revisionId,
   sha256:c.pin.sha256,closure_hash:c.pin.closureHash,payload:c.meta})),
  v2_blob_refs:capsules.map(c=>JSON.stringify({scope,content_id:c.pin.contentId,revision_id:c.pin.revisionId,
   sha256:audio.sha256,byte_length:audio.byteLength})),
  snapshots:projections.flatMap(p=>[p.baseRow,p.row]).map(JSON.stringify),
  receipts:projections.map(p=>JSON.stringify(p.receipt)),...extra
 };
}
function arcAddReceipt(tables,r){
 return {...tables,receipts:[...tables.receipts,JSON.stringify(r)]};
}
function arcRemoveReceipt(tables,key){
 return {...tables,receipts:tables.receipts.filter(r=>JSON.parse(r).key!==key)};
}
function arcReplaceReceipt(tables,r){
 return arcAddReceipt(arcRemoveReceipt(tables,r.key),r);
}
function arcCascadeFixture(){
 const x=arcCapsule('capsule','P',cbManifest());
 const manifest=structuredClone(x.meta.manifest),template=JSON.parse(manifest.records.session_templates[0].payload);
 template.description='Revised immutable program';template.version=2;
 manifest.records.session_templates[0].payload=JSON.stringify(template);
 const y=arcCapsule('capsule','P',arcManifest(manifest));
 const definition={title:'Course',annotation:'',description:'',programs:[{stepId:'one',programId:'p',pin:x.pin}]};
 const course=cascadeCourseEntry('course',definition,[x.item],1,{v2:true});
 const prior=arcProjection(1,[x.item,course],[x]);
 const affected=cascadeAffectedRoots(prior.next.snapshot,x.pin.contentId,
  capsuleProjectionFacts(x.meta.manifest,x.meta.files),capsuleProjectionFacts(y.meta.manifest,y.meta.files));
 const rebuilt=rebuildCascadeCourses(prior.base,x.item,y.item,affected,2);
 const result=arcProjection(2,rebuilt.items,[y]);
 const pins=affected.map(i=>{
  const target=result.facts.items.find(n=>n.contentId===i.contentId);
  return {type:i.node.type,logicalId:i.node.logicalId,oldPin:i.node,newPin:target.node};
 });
 const newNode=result.next.snapshot.nodes.find(n=>n.ref.type==='program');
 const {title,annotation,description,categoryIds,coverSha256}=newNode.card;
 const editorial={cards:[{ref:newNode.ref,card:{title,annotation,description,categoryIds,coverSha256}}],coverBindings:[]};
 const projectionEditorial={expectedProjectionId:prior.next.head.snapshotId,editorial};
 const actor=['u','i',1,1],scope=prior.base.scope,operationId='p22-v2-'+digest([actor,'upload',false,'cascade-op']);
 const p={capability:'p22.files.v2',operationId,direction:'upload',scope,snapshotId:prior.baseHead.snapshotId,
  actor,expiresAt:1796551000,pin:y.pin,meta:y.meta,course:null,missing:[],reused:y.meta.files,transfer:null,
  locators:{},projectionEditorial};
 const planHash=digest(p),plan={uid:'u',iid:'i',operation_id:operationId,role_version:1,
  installation_generation:1,fingerprint:digest({scope,requestId:'cascade-op',snapshotId:p.snapshotId,
   contentId:y.pin.contentId,meta:{title:y.meta.title,manifest:y.meta.manifest,files:y.meta.files},
   schemaVersion:2,expectedProjectionId:projectionEditorial.expectedProjectionId,editorial}),
  plan_hash:planHash,payload:p,cancelled:true};
 const transferReceiptId=null,prepareKey='v2-prepare:'+digest([actor,operationId]);
 const prepare={key:prepareKey,fingerprint:digest({scope,operationId,planHash,transferReceiptId}),
  payload:{source:'authoritative-sql',status:'VERIFIED',receiptId:prepareKey,operationId,planHash,
   pin:y.pin,transferReceiptId}};
 const preview={source:'authoritative-sql',baseHead:prior.baseHead,replacementPin:y.pin,affected:pins};
 const s=result.next.snapshot,cascadeHash=digest({preview,planHash,actor,projectionId:prior.next.head.snapshotId,
  items:result.base.items,nodes:s.nodes,files:s.files,categories:s.categories,
  vitrineConfig:s.vitrineConfig,configRevision:s.configRevision});
 const requestId='cascade-publish',key='v2-publish:'+digest([actor,requestId]);
 const q={schemaVersion:2,scope,operationId,planHash,transferReceiptId,requestId,expectedRevision:1,
  expectedSnapshotId:prior.baseHead.snapshotId,cascadeHash};
 const publication={key,fingerprint:digest(q),payload:{source:'authoritative-sql',status:'PUBLISHED',
  receiptId:key,operationId,planHash,pin:y.pin,transferReceiptId,head:result.baseHead,
  projectionHead:result.next.head,projectionEditorial,cascadeHash,
  cascade:{baseHead:prior.baseHead,affected:pins}}};
 let tables=arcTables([prior,result],[x,y],{v2_plans:[JSON.stringify(plan)]});
 tables=arcAddReceipt(arcAddReceipt(tables,prepare),publication);
 return {tables,prior,result,plan,prepare,publication,pins};
}
test('FINAL-ARC B: valid historical cascade with retained plan, prepare and rebuilt course',()=>{
 const a=arcCascadeFixture();
 assert.equal(a.pins.length,2);
 assert.deepEqual(a.pins.map(i=>i.type),['program','course']);
 assert.deepEqual(mediaIndex({tables:a.tables}).map(f=>f.sha256),[audio.sha256]);
 // Same verified base/affected data; remove only the required evidence.
 assert.throws(()=>mediaIndex({tables:{...a.tables,v2_plans:[]}}),e=>e.code==='BACKUP_ARCHIVE_PLAN');
 assert.throws(()=>mediaIndex({tables:arcRemoveReceipt(a.tables,a.prepare.key)}),e=>e.code==='BACKUP_CASCADE_PREPARE');
 const wrong=structuredClone(a.prepare);wrong.fingerprint=hash('f');
 assert.throws(()=>mediaIndex({tables:arcReplaceReceipt(a.tables,wrong)}),e=>e.code==='BACKUP_CASCADE_PREPARE');
 const affected=structuredClone(a.publication);affected.payload.cascade.affected.reverse();
 assert.throws(()=>mediaIndex({tables:arcReplaceReceipt(a.tables,affected)}),e=>e.code==='BACKUP_CASCADE_AFFECTED');
 const wrongHash=structuredClone(a.publication);wrongHash.payload.cascadeHash=hash('e');
 assert.throws(()=>mediaIndex({tables:arcReplaceReceipt(a.tables,wrongHash)}),e=>e.code==='BACKUP_CASCADE_HASH');
});
test('FINAL-ARC V1: two exact historical lineage receipts, legacy missing chain and broken link',()=>{
 const a=arcCascadeFixture(),history=[a.prior.baseRow,a.result.baseRow];
 const chain=courseLineageHistory(history,a.result.baseHead,'course');
 assert.equal(chain.length,2);
 const lineage=chain.map(p=>({key:'course-lineage-v1:'+digest([p.scope,p.courseId,p.courseRevisionId]),
  fingerprint:digest(p),payload:p}));
 assert.equal(lineage[1].payload.previousLineageRef,lineage[0].key);
 assert.deepEqual(mediaIndex({tables:a.tables}).map(f=>f.sha256),[audio.sha256]); // old history, progress not admitted
 const tables=lineage.reduce(arcAddReceipt,a.tables);
 assert.deepEqual(mediaIndex({tables}).map(f=>f.sha256),[audio.sha256]);
 assert.throws(()=>mediaIndex({tables:arcRemoveReceipt(tables,lineage[0].key)}),e=>e.code==='BACKUP_LINEAGE_LINK');
 const wrong=structuredClone(lineage[1]);wrong.payload.previousLineageRef=null;wrong.fingerprint=digest(wrong.payload);
 assert.throws(()=>mediaIndex({tables:arcReplaceReceipt(tables,wrong)}),e=>e.code==='BACKUP_LINEAGE_HISTORY');
 const tampered={...lineage[1],fingerprint:hash('d')};
 assert.throws(()=>mediaIndex({tables:arcReplaceReceipt(tables,tampered)}),e=>e.code==='BACKUP_LINEAGE_RECEIPT');
});
function arcChildFixture({reuse=false}={}){
 // A track-only selective manifest currently has an unresolved dependency
 // issue in the producer. Use an actual module child containing the track,
 // with separate canonical roots for every node required by deny mapping.
 const m=cbManifest(),step={id:'audio-step',kind:'audio',title:'A',audioAssetId:'a'};
 m.records.module_definitions=[{id:'m',payload:JSON.stringify({id:'m',title:'M',
  description:'',version:1,updatedAt:cbDate,items:[step]})}];
 const template=JSON.parse(m.records.session_templates[0].payload);
 template.plan={steps:[step],phases:[{id:'phase',typeId:'preparation',title:'Phase',children:[
  {id:'child',title:'M',definitionId:'m',definitionVersion:1,items:[step]}]}]};
 m.records.session_templates[0].payload=JSON.stringify(template);
 const parent=arcCapsule('capsule','P',arcManifest(m));
 const moduleManifest=structuredClone(m);moduleManifest.scope='module';moduleManifest.records.session_templates=[];
 const module=arcCapsule('module-root','M',arcManifest(moduleManifest));
 const trackManifest=structuredClone(moduleManifest);trackManifest.scope='track';
 trackManifest.records.module_definitions=[];trackManifest.dependencies=[];
 const track=arcCapsule('track-root','A',arcManifest(trackManifest));
 const v=arcProjection(1,[parent.item,module.item,track.item],[parent,module,track]);
 const target=v.next.snapshot.nodes.find(n=>n.ref.type==='module'),scope=v.base.scope;
 const requestId='child-one',request={scope,requestId,snapshotId:v.baseHead.snapshotId,
  projectionId:v.next.head.snapshotId,parentPin:parent.pin,node:target.ref,subgraphHash:target.subgraphHash,
  present:reuse?[audio]:[]};
 const {child,denyBinding}=childProjectionBinding(v.baseHead,v.base,v.next,parent.meta,request);
 const actor=['u','i',1,1],operationId='p22-v2-'+digest([['u','i',1],'child-download',requestId]);
 const missing=reuse?[]:child.files,reused=reuse?child.files:[];
 const manifest={schemaVersion:1,root:{contentId:parent.pin.contentId,revisionId:parent.pin.revisionId,sha256:parent.pin.sha256},
  files:missing.map(blobFile)};
 const transfer=reuse?null:{operationId,direction:'download',snapshotId:request.snapshotId,manifestHash:digest(manifest),manifest};
 const p={capability:'p22.children.v1',operationId,direction:'download',scope,snapshotId:request.snapshotId,
  projectionId:request.projectionId,actor,expiresAt:1796551000,pin:parent.pin,meta:parent.meta,course:null,
  child,denyBinding,missing,reused,transfer,locators:{[audio.sha256]:'old-provider-locator'}};
 const planHash=digest(p),plan={uid:'u',iid:'i',operation_id:operationId,role_version:1,installation_generation:1,
  fingerprint:digest(request),plan_hash:planHash,payload:p,cancelled:true};
 const binding={uid:'u',iid:'i',operation_id:operationId,package_operation_id:transfer?operationId:null,
  plan_operation_id:operationId,snapshot_id:p.snapshotId,manifest_hash:transfer?.manifestHash??null,
  plan_hash:planHash,trust_revision:1,user_generation:1,installation_generation:1,key_version:1,admitted_at:1796550000};
 const transferReceiptId=transfer?'package-media:'+digest(['u','i',operationId]):null;
 const key='v2-child-install:'+digest([['u','i',1],operationId]);
 const receipt={key,fingerprint:digest({scope,operationId,planHash,transferReceiptId,
  localCommit:{parentPin:parent.pin,node:child.node,subgraphHash:child.subgraphHash,files:child.files,atomicCommit:true}}),
  payload:{source:'authoritative-sql',status:'CHILD_INSTALLED',receiptId:key,operationId,planHash,
   parentPin:parent.pin,node:child.node,subgraphHash:child.subgraphHash,transferReceiptId,
   localEvidence:'client-reported-atomic-commit'}};
 const packet=transfer?{uid:'u',iid:'i',operation_id:operationId,role_version:1,installation_generation:1,
  direction:'download',manifest_hash:transfer.manifestHash,fingerprint:digest(transfer),manifest:transfer,
  expires_at:1796551000,cancelled:true}:null;
 let tables=arcTables([v],[parent,module,track],{v2_plans:[JSON.stringify(plan)],
  iam_download_bindings:[JSON.stringify(binding)],package_admissions:packet?[JSON.stringify(packet)]:[]});
 if(transfer)tables=arcAddReceipt(tables,{key:transferReceiptId,fingerprint:transfer.manifestHash,
  payload:{receiptId:transferReceiptId,operationId,manifestHash:transfer.manifestHash,direction:'download',
   files:missing.length,verified:true}});
 tables=arcAddReceipt(tables,receipt);
 return {tables,plan,receipt,binding,parent,transferReceiptId};
}
test('FINAL-ARC V3: verified child plan with transfer and all-reuse; cancelled historical binding is not authority',()=>{
 for(const reuse of [false,true]){
  const a=arcChildFixture({reuse});
  assert.equal(a.plan.payload.child.node.type,'module');
  assert.equal(a.plan.payload.denyBinding.rootPins.length,3);
  assert.deepEqual(mediaIndex({tables:a.tables}).map(f=>f.sha256),[audio.sha256]);
  assert.deepEqual(mediaIndex({tables:arcRemoveReceipt(a.tables,a.receipt.key)}).map(f=>f.sha256),[audio.sha256]);
  assert.throws(()=>mediaIndex({tables:{...a.tables,v2_plans:[]}}),e=>e.code==='BACKUP_CHILD_RECEIPT_ORPHAN');
  assert.throws(()=>mediaIndex({tables:{...a.tables,iam_download_bindings:[]}}),e=>e.code==='BACKUP_CHILD_IAM_BINDING');
  const bad={...a.receipt,fingerprint:hash('d')};
  assert.throws(()=>mediaIndex({tables:arcReplaceReceipt(a.tables,bad)}),e=>e.code==='BACKUP_CHILD_RECEIPT');
  if(!reuse)assert.throws(()=>mediaIndex({tables:arcRemoveReceipt(a.tables,a.transferReceiptId)}),
   e=>e.code==='BACKUP_ARCHIVE_TRANSFER');
  // Real valid plan remains stored. Forge an otherwise full-shaped parent
  // receipt using this child's operation/hash: it must hit promotion guard.
  const p=a.plan.payload,fullKey='v2-install:'+digest([['u','i',1],p.operationId]);
  const full={key:fullKey,fingerprint:digest({scope:p.scope,operationId:p.operationId,
   planHash:a.plan.plan_hash,transferReceiptId:a.transferReceiptId,localCommit:{pin:p.pin,files:p.meta.files,atomicCommit:true}}),
   payload:{source:'authoritative-sql',status:'INSTALLED',receiptId:fullKey,operationId:p.operationId,
    planHash:a.plan.plan_hash,pin:p.pin,transferReceiptId:a.transferReceiptId,localEvidence:'client-reported-atomic-commit'}};
  assert.throws(()=>mediaIndex({tables:arcAddReceipt(a.tables,full)}),e=>e.code==='BACKUP_CHILD_PARENT_PROMOTION');
  const alias={...full,key:'v2-course-installed:'+hash('a')};
  assert.throws(()=>mediaIndex({tables:arcAddReceipt(a.tables,alias)}),e=>e.code==='BACKUP_CHILD_PARENT_PROMOTION');
 }
});

test('C-B V3-TRACK: standalone child keeps exact root, module and program dependencies unchanged',()=>{
 const m=cbManifest(),step={id:'audio-step',kind:'audio',title:'A',audioAssetId:'a'};
 m.records.module_definitions=[{id:'m',payload:JSON.stringify({id:'m',title:'M',
  description:'',version:1,updatedAt:cbDate,items:[step]})}];
 const template=JSON.parse(m.records.session_templates[0].payload);
 template.plan={steps:[step],phases:[{id:'phase',typeId:'preparation',title:'Phase',children:[
  {id:'child',title:'M',definitionId:'m',definitionVersion:1,items:[step]}]}]};
 m.records.session_templates[0].payload=JSON.stringify(template);
 const parent=arcCapsule('capsule','P',arcManifest(m));
 const facts=capsuleProjectionFacts(parent.meta.manifest,parent.meta.files);
 for(const type of ['track','module','program']){
  const target=facts.nodes.find(n=>n.ref.type===type).ref;
  const child=selectiveCapsuleManifest(parent.meta.manifest,parent.meta.files,target);
  assert.deepEqual(child.manifest.dependencies,type==='track'?[]:['a']);
  assert.deepEqual(child.files,parent.meta.files);
  const checked=inspectMeta('client:public',parent.pin.contentId,{title:parent.meta.title,
   manifest:child.manifest,files:child.files});
  assert.equal(checked.payload.roots.length,1);
  assert.equal(checked.payload.roots[0].digest,target.sha256);
  assert.equal(checked.pin.revisionId,target.revisionId);
  assert.equal(child.facts.nodes.some(n=>digest(n.ref)===digest(target)),true);
 }
});

 
// S2/S3 B: explicit archive profile and historical empty-profile closure.
// Test-source only; physical PostgreSQL rendering/restore needs an isolated run.
import {productArchiveProfile,assertProductArchive} from '../adapters/backup_postgres.mjs';
test('product archive profiles are separate, exact opt-in and fail closed',()=>{
 const flags={productRatings:true,productDiary:true};
 const selected=productArchiveProfile(flags);
 assert.deepEqual(productArchiveProfile(null),[]);
 assert.deepEqual(selected.map(m=>m.id),['013','014']);
 assert.deepEqual(selected.map(m=>m.tables.length),[10,8]);
 assert.throws(()=>productArchiveProfile({productRatings:'true'}),/BACKUP_PRODUCT_PROFILE_INVALID/);
 const snapshot={migrations:selected.map(({id,sha256})=>({id,sha256})),
  tables:Object.fromEntries(selected.flatMap(m=>m.tables).map(n=>[n,[]]))};
 assert.deepEqual(assertProductArchive(snapshot,flags).map(m=>m.id),['013','014']);
 assert.throws(()=>assertProductArchive(snapshot,null),/BACKUP_PRODUCT_INVENTORY/);
 const missing=structuredClone(snapshot);delete missing.tables.product_rating_targets;
 assert.throws(()=>assertProductArchive(missing,flags),/BACKUP_PRODUCT_INVENTORY/);
 const wrong=structuredClone(snapshot);wrong.migrations[0].sha256='0'.repeat(64);
 assert.throws(()=>assertProductArchive(wrong,flags),/BACKUP_PRODUCT_INVENTORY/);
 const populated=structuredClone(snapshot);populated.tables.product_diary_entries.push('{}');
 assert.throws(()=>assertProductArchive(populated,flags),/BACKUP_PRODUCT_CLOSURE_NOT_QUALIFIED/);
 const legacy={migrations:[{id:'001',sha256:'0'.repeat(64)}],tables:{identities:[]}};
 assert.deepEqual(assertProductArchive(legacy,flags,{historical:true}),[]);
 assert.throws(()=>assertProductArchive(legacy,flags),/BACKUP_PRODUCT_INVENTORY/);
 const extra=structuredClone(legacy);extra.tables.product_diary_unknown=[];
 assert.throws(()=>assertProductArchive(extra,flags,{historical:true}),/BACKUP_PRODUCT_INVENTORY/);
});
