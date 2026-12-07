import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {fail} from './security.mjs';
import manifest from './schema_manifest.json' with {type:'json'};

export const schemaInventorySql = `
 SELECT 'table' AS kind, c.relname AS name, '' AS definition
 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='p22_stage26' AND c.relkind='r'
 UNION ALL
 SELECT 'column', c.relname||'.'||a.attname,
  pg_catalog.format_type(a.atttypid,a.atttypmod)||CASE WHEN a.attnotnull THEN ' NOT NULL' ELSE '' END
 FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON c.oid=a.attrelid
 JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='p22_stage26' AND c.relkind='r' AND a.attnum>0 AND NOT a.attisdropped
 UNION ALL
 SELECT 'constraint', c.relname||'.'||con.conname, pg_catalog.pg_get_constraintdef(con.oid)
 FROM pg_catalog.pg_constraint con JOIN pg_catalog.pg_class c ON c.oid=con.conrelid
 JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='p22_stage26' AND con.convalidated AND con.contype IN ('p','u','f','c','x')
 UNION ALL
 SELECT 'index', c.relname, pg_catalog.pg_get_indexdef(c.oid)
 FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid=i.indexrelid
 JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='p22_stage26' AND i.indisvalid AND i.indisready
`;

export function schemaEvidenceKey({kind,name,definition}) {
 return [kind,name,definition.replaceAll('p22_stage26.','')].join('|');
}

export function schemaProfile({driveVault=false,packageAdmission=false,packageMedia=false,capsulesV2=false,adminV1=false,billing=false,productRatings=false,productDiary=false}={}) {
 const enabled = {
  '001':true, '002':billing, '003':true, '004':driveVault,
  '005':packageAdmission||packageMedia||capsulesV2, '006':packageMedia||capsulesV2,
  '007':capsulesV2, '008':adminV1,
 };
 // Product fingerprints are separate from legacy and frozen IAM manifests.
 // Exact true is opt-in. No existing migration caller supplies these flags.
 const productEnabled = {'013':productRatings===true,'014':productDiary===true};
 return [...manifest.migrations.filter(({id})=>enabled[id]),
  ...manifest.productMigrations.filter(({id})=>productEnabled[id])];
}

export async function readMigration({file,sha256}) {
 const sql=await readFile(new URL('../sql/'+file,import.meta.url));
 if(createHash('sha256').update(sql).digest('hex')!==sha256)fail('SCHEMA_MANIFEST_MISMATCH');
 return sql.toString('utf8');
}

export async function verifySchemaTarget(client,expectedDatabase) {
 if(expectedDatabase===undefined)return;
 const {rows:[target]}=await client.query('SELECT current_database() AS database');
 if(target?.database!==expectedDatabase)fail('SCHEMA_TARGET_MISMATCH');
}

// Observed compatibility says nothing about when or how the objects were created.
export async function probeSchema(client,profile,{expectedDatabase}={}) {
 await verifySchemaTarget(client,expectedDatabase);
 const {rows}=await client.query(schemaInventorySql);
 return compareSchema(rows,profile);
}

export function compareSchema(rows,profile) {
 const actual=new Set(rows.map(schemaEvidenceKey));
 const migrations=profile.map(({id,requires})=>({
  id, missing:requires.filter(key=>!actual.has(key)),
  ...(['013','014'].includes(id)?{unexpected:[...actual].filter(key=>
   key.split('|')[1]?.startsWith(id==='013'?'product_rating_':'product_diary_') && !requires.includes(key)).sort()}:{}),
 }));
 return {schema:manifest.schema,migrations,compatible:migrations.every(({missing,unexpected})=>missing.length===0 && (!unexpected||unexpected.length===0))};
}
