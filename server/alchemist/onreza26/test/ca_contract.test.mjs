import test from 'node:test';
import assert from 'node:assert/strict';
import {
 catalogProjectionAudioClosure,verifyCatalogProjectionAudioClosure,catalogProjectionBytes,
 verifyCatalogProjectionBindingV2,catalogProjectionAudioUnion,digest,
} from '../core/contracts.mjs';
import {projectProgramRatingV2,programRatingV2AggregateChanged} from '../adapters/admin_events.mjs';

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
