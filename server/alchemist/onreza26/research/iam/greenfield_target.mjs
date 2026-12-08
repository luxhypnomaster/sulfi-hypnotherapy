// Exact selected existing target tables, no migration or deletion here.
// The protected executor applies pinned SQL first. This checks actual empty
// product/identity state, not a claim that the old database never had users.
const required=[
 'identities','authority','installations','sessions','snapshots','heads','receipts','outbox','installation_security','drive_oauth_vault',
 'package_admissions','package_media','published_media','catalog_media_revisions','capsule_proof_jobs','v2_blobs','v2_meta','v2_blob_refs','v2_plans',
 'admin_tracking','admin_drive_observations','admin_accounts','admin_account_rollups','admin_transfer_facts','admin_programs',
 'admin_program_releases','admin_rating_epochs','admin_install_releases','admin_program_installs','admin_rating_events','admin_rating_votes',
 'admin_contact_events','admin_contact_ack','admin_rate','admin_incidents','admin_incident_ack',
 'iam_installation_identity','iam_trust_links','iam_user_security','iam_session_families','iam_policy_versions','iam_security_events',
 'iam_security_state','iam_enrollment_challenges','iam_resume_challenges','iam_access_bindings','iam_legacy_installation_claims',
 'iam_download_bindings','iam_content_denials','iam_stepup_challenges','iam_rate_windows'];
export async function assertVirginTarget(c){
 const tables=(await c.query("SELECT tablename FROM pg_tables WHERE schemaname='p22_stage26' ORDER BY tablename")).rows.map(x=>x.tablename);
 const allowed=new Set([...required,'billing_cache']);
 if(tables.length!==new Set(tables).size||required.some(t=>!tables.includes(t))||tables.some(t=>!allowed.has(t)))throw Error('IAM_GREENFIELD_INVENTORY');
 // Vault is protected infrastructure configuration, not migrated user data.
 // The singleton and optional canonical admin-tracking seed are the only
 // product-state exceptions; neither can authorize an old user.
 for(const t of tables){
  if(['drive_oauth_vault','iam_security_state','admin_tracking'].includes(t))continue;
  if((await c.query('SELECT 1 FROM p22_stage26.'+t+' LIMIT 1')).rows.length)throw Error('IAM_GREENFIELD_NOT_VIRGIN');
 }
 const tracking=(await c.query('SELECT scope,started_ms FROM p22_stage26.admin_tracking')).rows;
 if(tracking.length>1||tracking.some(r=>r.scope!=='client:public'||!/^([1-9][0-9]{0,18})$/.test(String(r.started_ms))))throw Error('IAM_GREENFIELD_NOT_VIRGIN');
 const state=(await c.query("SELECT scope,revision,recovery_status FROM p22_stage26.iam_security_state")).rows;
 if(state.length!==1||state[0].scope!=='global'||String(state[0].revision)!=='0'||state[0].recovery_status!=='QUARANTINED')throw Error('IAM_GREENFIELD_NOT_VIRGIN');
 return true;
}
export function assertVirginAuthority(current,ownerSubject){
 const r=current?.record,a=r?.authority,o=a?.accounts?.[0];
 if(r?.sequence!==1||r.previous!=='0'.repeat(64)||a?.securityRevision!=='0'||a?.accounts?.length!==1||
  a.installations.length||a.links.length||o.subject!==ownerSubject||o.issuer!=='https://accounts.google.com'||
  o.role!=='OWNER'||o.blocked||o.roleVersion!==1||o.userGeneration!=='1')throw Error('IAM_GREENFIELD_AUTHORITY');
 return true;
}
