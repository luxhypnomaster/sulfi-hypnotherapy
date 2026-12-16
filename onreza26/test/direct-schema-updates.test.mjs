import test from 'node:test';
import assert from 'node:assert/strict';
import {digest} from '../core/contracts.mjs';
import {directSchemaVersion,planDirectSchemaUpdates} from '../research/iam/direct_schema_updates.mjs';
const baseline='a'.repeat(64);
const body={version:2,file:'015_direct_schema_history.sql',sha256:'8f159ad473da301ced21f26525a8dc62d832b8a83f3d7960b78561f3622da8d2',baseline_fingerprint:baseline,previous_fingerprint:baseline};
const complete={...body,fingerprint:digest(body)};
test('known baseline plans only the missing immutable next migration',()=>{
 const p=planDirectSchemaUpdates([],baseline);
 assert.equal(p.version,1);assert.equal(p.pending.length,1);
 assert.equal(p.pending[0].file,body.file);assert.equal(p.pending[0].sha256,body.sha256);
 assert.equal(p.previous,baseline);
});
test('committed history produces no replay',()=>{
 const p=planDirectSchemaUpdates([complete],baseline);
 assert.equal(p.version,directSchemaVersion);assert.equal(p.pending.length,0);assert.equal(p.previous,complete.fingerprint);
});
test('malformed, changed, future, foreign or extra history fails closed',()=>{
 for(const row of [{...complete,version:3},{...complete,file:'other.sql'},{...complete,sha256:'b'.repeat(64)},{...complete,baseline_fingerprint:'b'.repeat(64)},{...complete,previous_fingerprint:'b'.repeat(64)},{...complete,fingerprint:'b'.repeat(64)},{...complete,extra:true},null]){
  assert.throws(()=>planDirectSchemaUpdates([row],baseline),/DIRECT_SCHEMA_HISTORY_CONFLICT/);
 }
 assert.throws(()=>planDirectSchemaUpdates([complete,complete],baseline),/DIRECT_SCHEMA_HISTORY_CONFLICT/);
 assert.throws(()=>planDirectSchemaUpdates([], 'not-a-digest'),/DIRECT_SCHEMA_HISTORY_CONFLICT/);
});
