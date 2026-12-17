-- Only after native V2 initialization and verified DIRECT readiness. No token is returned.
DO $maintenance$
BEGIN
 PERFORM set_config('search_path','pg_catalog',true);
 PERFORM set_config('lock_timeout','3s',true);
 IF current_setting('server_version_num')::int / 10000 <> 17 OR current_user <> session_user OR
    encode(sha256(convert_to(current_database()||'|'||current_user,'UTF8')),'hex') <> '2adc6c71ee857e31e5322dfaebb5d542bfd24401b9a205f0e99d097574de4a59'
 THEN RAISE EXCEPTION 'TARGET_MISMATCH'; END IF;
 IF NOT pg_try_advisory_xact_lock(2726001) THEN RAISE EXCEPTION 'BUSY'; END IF;
 LOCK TABLE p22_before_direct_04.drive_oauth_vault IN SHARE MODE NOWAIT;
 LOCK TABLE p22_stage26.drive_oauth_vault IN SHARE ROW EXCLUSIVE MODE NOWAIT;
 IF (SELECT count(*) FROM p22_before_direct_04.drive_oauth_vault) <> 1 OR NOT EXISTS (
   SELECT 1 FROM p22_before_direct_04.drive_oauth_vault WHERE
   encode(sha256(convert_to(client_id||'|'||folder_id,'UTF8')),'hex')='3262bfb8e2188de94115a4ae7989eb0ddc4b8b5bfe9ac200d49da70ff3dabed9'
   AND length(owner_permission_id)>0 AND length(encrypted_refresh_token)>37)
 THEN RAISE EXCEPTION 'VAULT_CONFLICT'; END IF;
 IF EXISTS (SELECT FROM p22_stage26.drive_oauth_vault)
 OR NOT EXISTS (SELECT FROM p22_stage26.iam_security_state WHERE scope='global' AND recovery_status='READY')
 OR NOT EXISTS (SELECT FROM p22_stage26.schema_migrations WHERE version=2 AND sha256='8f159ad473da301ced21f26525a8dc62d832b8a83f3d7960b78561f3622da8d2')
 OR (SELECT count(DISTINCT key) FROM p22_stage26.receipts WHERE key IN ('iam:greenfield-schema:v1','iam:direct-registry:v1'))<>2
 THEN RAISE EXCEPTION 'TARGET_NOT_READY_OR_VAULT_OCCUPIED'; END IF;
 INSERT INTO p22_stage26.drive_oauth_vault (client_id,folder_id,owner_permission_id,encrypted_refresh_token,created_at)
 SELECT client_id,folder_id,owner_permission_id,encrypted_refresh_token,created_at FROM p22_before_direct_04.drive_oauth_vault;
 IF (SELECT count(*) FROM p22_stage26.drive_oauth_vault)<>1 OR EXISTS (
 SELECT * FROM p22_before_direct_04.drive_oauth_vault EXCEPT SELECT * FROM p22_stage26.drive_oauth_vault)
 THEN RAISE EXCEPTION 'VAULT_VERIFY_FAILED'; END IF;
END;
$maintenance$;
