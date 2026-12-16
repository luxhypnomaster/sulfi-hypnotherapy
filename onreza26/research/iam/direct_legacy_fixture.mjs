// Isolated conversion candidate. Not imported by production startup.
// Caller must own a SERIALIZABLE transaction and externally exclude old writers.
// This module deliberately does not admit IAM or authorize production cutover.
import {digest} from '../../core/contracts.mjs';
import {schemaInventorySql,schemaEvidenceKey,verifySchemaTarget} from '../../core/schema_profile.mjs';
import {greenfieldBaseProfile,readGreenfieldIamSql,assertGreenfieldTriggers} from './greenfield_target.mjs';
import {advanceDirectSchema} from './direct_schema_updates.mjs';
import {assertR1Inventory} from './p22_iam_candidate.mjs';
export const legacyReceiptKey='iam:legacy-schema-transition:v1';
const fail=()=>{throw Error('DIRECT_LEGACY_BASELINE_UNKNOWN');};
export function legacyBaseline(rows){
 const keys=rows.map(schemaEvidenceKey).sort();
 const required=[...new Set(greenfieldBaseProfile().flatMap(m=>m.requires))];
 const tables=required.filter(k=>k.startsWith('table|')).sort();
 const actual=keys.filter(k=>k.startsWith('table|'));
 if(JSON.stringify(actual)!==JSON.stringify(tables)||required.some(k=>!keys.includes(k)))fail();
 return {tables:tables.map(k=>k.split('|')[1]),fingerprint:digest(keys)};
}
export function legacyProvenance(binding,baseline){
 const fields=['database','scope','epoch','targetRef','authorityDigest'];
 if(!binding||Object.keys(binding).length!==fields.length||fields.some(k=>typeof binding[k]!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(binding[k]))||!/^[a-f0-9]{64}$/.test(binding.authorityDigest)||!/^[a-f0-9]{64}$/.test(baseline))fail();
 return {version:1,origin:'LEGACY',...binding,baseline};
}
// Fixture-only entrypoint: no production connection or writer-fence assertion.
export async function convertLegacyFixture(c,binding){
 await verifySchemaTarget(c,binding.database);
 if(!/^p22_fixture_[a-z0-9_]+$/.test(binding.database))throw Error('DIRECT_LEGACY_FIXTURE_ONLY');
 await c.query('SELECT pg_advisory_xact_lock(2726001)');
 const initial=legacyBaseline((await c.query(schemaInventorySql)).rows);
 await c.query('LOCK TABLE '+initial.tables.map(t=>'p22_stage26."'+t+'"').join(',')+' IN ACCESS EXCLUSIVE MODE');
 const locked=legacyBaseline((await c.query(schemaInventorySql)).rows);
 if(locked.fingerprint!==initial.fingerprint)fail();
 const existing=await c.query("SELECT key FROM p22_stage26.receipts WHERE key LIKE 'iam:%'");
 if(existing.rows.length)fail();
 const receipt=legacyProvenance(binding,locked.fingerprint);
 for(const sql of await readGreenfieldIamSql())await c.query(sql);
 await assertR1Inventory(c);await assertGreenfieldTriggers(c);
 const active=await c.query('SELECT 1 FROM p22_stage26.sessions WHERE NOT revoked LIMIT 1');
 if(active.rows.length)throw Error('DIRECT_LEGACY_SESSION_ACTIVE');
 const q=await c.query('INSERT INTO p22_stage26.receipts(key,fingerprint,payload) VALUES($1,$2,$3) RETURNING fingerprint',[legacyReceiptKey,digest(receipt),receipt]);
 if(q.rows.length!==1||q.rows[0].fingerprint!==digest(receipt))throw Error('DIRECT_LEGACY_RECEIPT_UNKNOWN');
 await advanceDirectSchema(c,receipt);
 return receipt;
}
