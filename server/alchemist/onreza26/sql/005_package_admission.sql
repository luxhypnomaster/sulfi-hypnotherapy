-- Explicit opt-in migration for the STAGING package gate.
CREATE TABLE IF NOT EXISTS p22_stage26.package_admissions (
 uid text NOT NULL REFERENCES p22_stage26.identities(uid),
 iid text NOT NULL REFERENCES p22_stage26.installations(iid),
 operation_id text NOT NULL,
 role_version bigint NOT NULL,
 installation_generation bigint NOT NULL,
 direction text NOT NULL CHECK (direction IN ('upload', 'download')),
 manifest_hash text NOT NULL,
 fingerprint text NOT NULL,
 manifest jsonb NOT NULL,
 expires_at bigint NOT NULL,
 cancelled boolean NOT NULL DEFAULT false,
 PRIMARY KEY(uid,iid,operation_id)
);
