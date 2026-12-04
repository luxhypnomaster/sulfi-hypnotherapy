-- Caller owns the transaction; never run outside an isolated controlled migration/restore.
-- IAM-01C candidate: only for isolated tests, NOT a runtime migration.
-- Must not execute until all current readers/writers/fences and backup formats are migrated.
-- Old installations remain as stable iid anchors for sessions/content; historical owner
-- claims are preserved but do not grant any cryptographic trust.
CREATE TABLE IF NOT EXISTS p22_stage26.iam_legacy_installation_claims (
 iid text PRIMARY KEY REFERENCES p22_stage26.installations(iid),
 uid text NOT NULL REFERENCES p22_stage26.identities(uid)
);
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='p22_stage26'
    AND table_name='installations' AND column_name='uid') THEN
  INSERT INTO p22_stage26.iam_legacy_installation_claims(iid,uid)
   SELECT iid,uid FROM p22_stage26.installations
   ON CONFLICT(iid) DO NOTHING;
  -- Explicit non-CASCADE drop: a dependent object must block the migration.
  -- Legacy credentials never become valid cryptographic sessions.
  UPDATE p22_stage26.sessions SET revoked=true,version=version+1 WHERE NOT revoked;
  ALTER TABLE p22_stage26.installations DROP COLUMN uid;
 END IF;
END $$;
