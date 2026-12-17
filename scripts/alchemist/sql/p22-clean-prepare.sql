-- Only after excluding the old writer. Execute as one statement on the pinned database.
DO $maintenance$
BEGIN
 PERFORM set_config('search_path','pg_catalog',true);
 PERFORM set_config('lock_timeout','3s',true);
 IF current_setting('server_version_num')::int / 10000 <> 17 OR current_user <> session_user OR
    encode(sha256(convert_to(current_database()||'|'||current_user,'UTF8')),'hex') <> '2adc6c71ee857e31e5322dfaebb5d542bfd24401b9a205f0e99d097574de4a59'
 THEN RAISE EXCEPTION 'TARGET_MISMATCH'; END IF;
 IF NOT pg_try_advisory_xact_lock(2726001) THEN RAISE EXCEPTION 'BUSY'; END IF;
 IF to_regnamespace('p22_before_direct_04') IS NOT NULL THEN RAISE EXCEPTION 'ALREADY_PREPARED'; END IF;
 IF EXISTS (SELECT FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND backend_type='client backend')
 OR EXISTS (SELECT FROM pg_prepared_xacts WHERE database=current_database()) THEN RAISE EXCEPTION 'OTHER_SESSION'; END IF;
 IF (SELECT string_agg(tablename,',' ORDER BY tablename COLLATE "C") FROM pg_tables WHERE schemaname='p22_stage26')
    IS DISTINCT FROM 'admin_account_rollups,admin_accounts,admin_contact_ack,admin_contact_events,admin_drive_observations,admin_incident_ack,admin_incidents,admin_install_releases,admin_program_installs,admin_program_releases,admin_programs,admin_rate,admin_rating_epochs,admin_rating_events,admin_rating_votes,admin_tracking,admin_transfer_facts,authority,capsule_proof_jobs,catalog_media_revisions,drive_oauth_vault,heads,identities,installation_security,installations,outbox,package_admissions,package_media,published_media,receipts,sessions,snapshots,v2_blob_refs,v2_blobs,v2_meta,v2_plans' THEN RAISE EXCEPTION 'SCHEMA_CHANGED'; END IF;
 LOCK TABLE p22_stage26.drive_oauth_vault IN ACCESS EXCLUSIVE MODE NOWAIT;
 IF (SELECT count(*) FROM p22_stage26.drive_oauth_vault) <> 1 OR NOT EXISTS (
   SELECT 1 FROM p22_stage26.drive_oauth_vault WHERE
   encode(sha256(convert_to(client_id||'|'||folder_id,'UTF8')),'hex')='3262bfb8e2188de94115a4ae7989eb0ddc4b8b5bfe9ac200d49da70ff3dabed9'
   AND length(owner_permission_id)>0 AND length(encrypted_refresh_token)>37)
 THEN RAISE EXCEPTION 'VAULT_CONFLICT'; END IF;
 ALTER SCHEMA p22_stage26 RENAME TO p22_before_direct_04;
 IF to_regnamespace('p22_stage26') IS NOT NULL OR to_regclass('p22_before_direct_04.drive_oauth_vault') IS NULL
 THEN RAISE EXCEPTION 'RENAME_FAILED'; END IF;
END;
$maintenance$;
