import test from 'node:test';
import assert from 'node:assert/strict';
import {legacyBaseline,legacyProvenance,convertLegacyFixture} from '../research/iam/direct_legacy_fixture.mjs';
import {greenfieldBaseProfile} from '../research/iam/greenfield_target.mjs';
const rows=[...new Set(greenfieldBaseProfile().flatMap(m=>m.requires))].map(k=>{const [kind,name,...definition]=k.split('|');return {kind,name,definition:definition.join('|')};});
const binding={database:'p22_fixture_legacy',scope:'scope',epoch:'epoch',targetRef:'target',authorityDigest:'a'.repeat(64)};
test('known legacy baseline has stable fingerprint',()=>assert.deepEqual(legacyBaseline(rows),legacyBaseline([...rows].reverse())));
test('unknown table and missing required object rejected',()=>{
 assert.throws(()=>legacyBaseline([...rows,{kind:'table',name:'unknown',definition:''}]),/DIRECT_LEGACY_BASELINE_UNKNOWN/);
 assert.throws(()=>legacyBaseline(rows.slice(1)),/DIRECT_LEGACY_BASELINE_UNKNOWN/);
});
test('legacy provenance is distinct and bound to observed schema',()=>{
 const p=legacyProvenance(binding,legacyBaseline(rows).fingerprint);
 assert.equal(p.origin,'LEGACY');assert.equal(p.database,binding.database);
 assert.throws(()=>legacyProvenance(binding,'invalid'),/DIRECT_LEGACY_BASELINE_UNKNOWN/);
});
test('production database rejected before locks or DDL',async()=>{
 const calls=[];const c={query:async(sql)=>{calls.push(sql);return {rows:[{database:'production'}]};}};
 await assert.rejects(convertLegacyFixture(c,{...binding,database:'production'}),/DIRECT_LEGACY_FIXTURE_ONLY/);
 assert.deepEqual(calls,['SELECT current_database() AS database']);
});
