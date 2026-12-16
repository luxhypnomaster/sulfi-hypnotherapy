// Disposable PG17 fixture only. No provider credentials or production entrypoint.
// Test reversible namespace isolation, not a proof of old-writer exclusion.
export async function rehearseCleanNamespace(c){
 const {rows:[db]}=await c.query('SELECT current_database() AS database');
 if(!/^p22_fixture_[a-z0-9_]+$/.test(db.database))throw Error('CLEAN_FIXTURE_ONLY');
 await c.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
 try{
  await c.query('SELECT pg_advisory_xact_lock(2726001)');
  const before=await c.query('SELECT to_jsonb(v) AS payload FROM p22_stage26.drive_oauth_vault v');
  if(before.rows.length!==1)throw Error('CLEAN_VAULT_COUNT');
  await c.query('ALTER SCHEMA p22_stage26 RENAME TO p22_fixture_retained');
  const after=await c.query('SELECT to_jsonb(v) AS payload FROM p22_fixture_retained.drive_oauth_vault v');
  if(JSON.stringify(before.rows)!==JSON.stringify(after.rows))throw Error('CLEAN_VAULT_CHANGED');
  const namespace=await c.query("SELECT 1 FROM pg_namespace WHERE nspname='p22_stage26'");
  if(namespace.rows.length)throw Error('CLEAN_NAMESPACE_OCCUPIED');
  return {state:'REHEARSAL_PASS',vaultPreserved:true,namespaceAbsent:true};
 }finally{await c.query('ROLLBACK');}
}
