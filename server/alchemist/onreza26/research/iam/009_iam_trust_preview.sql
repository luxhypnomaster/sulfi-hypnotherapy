-- IAM-01A preview only. NOT in the runtime schema manifest or operator migration.
-- Execute only on an isolated synthetic database after 001 and 003.
-- Legacy installations.uid and legacy auth remain untouched until coordinated cutover.
BEGIN;
CREATE TABLE IF NOT EXISTS p22_stage26.iam_installation_identity (
 iid text PRIMARY KEY REFERENCES p22_stage26.installations(iid),
 product text NOT NULL CHECK (product IN ('MASTER','CLIENT','PRO')),
 device_mode text NOT NULL CHECK (device_mode IN ('PERSONAL','SHARED')),
 key_id text NOT NULL UNIQUE,
 public_key_spki bytea NOT NULL CHECK (octet_length(public_key_spki)>0),
 key_fingerprint text NOT NULL UNIQUE CHECK (key_fingerprint ~ '^[0-9a-f]{64}$'),
 key_version bigint NOT NULL DEFAULT 1 CHECK (key_version>0),
 verified_at timestamptz NOT NULL,
 CHECK (device_mode='PERSONAL' OR product='PRO'),
 UNIQUE (iid,product,device_mode)
);
-- Only a verified key/product registration can be linked here. No implicit legacy grants.
CREATE TABLE IF NOT EXISTS p22_stage26.iam_trust_links (
 uid text NOT NULL REFERENCES p22_stage26.identities(uid),
 iid text NOT NULL,
 product text NOT NULL,
 device_mode text NOT NULL,
 status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','ACTIVE','REVOKED')),
 revision bigint NOT NULL DEFAULT 1 CHECK (revision>0),
 created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
 confirmed_at timestamptz,
 revoked_at timestamptz,
 PRIMARY KEY (uid,iid),
 FOREIGN KEY (iid,product,device_mode)
  REFERENCES p22_stage26.iam_installation_identity(iid,product,device_mode),
 CHECK (status<>'ACTIVE' OR confirmed_at IS NOT NULL),
 CHECK ((status='REVOKED')=(revoked_at IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS iam_personal_active_link
 ON p22_stage26.iam_trust_links(iid) WHERE status='ACTIVE' AND device_mode='PERSONAL';
CREATE INDEX IF NOT EXISTS iam_trust_links_installation ON p22_stage26.iam_trust_links(iid);
CREATE TABLE IF NOT EXISTS p22_stage26.iam_user_security (
 uid text PRIMARY KEY REFERENCES p22_stage26.identities(uid),
 blocked boolean NOT NULL DEFAULT false,
 generation bigint NOT NULL DEFAULT 1 CHECK (generation>0)
);
-- A family is account-bound, not an unrestricted bearer credential.
-- resume_digest is a proposed server-side digest of a durable account-bound proof;
-- it must NOT authorize by itself or replace a fresh key possession proof.
-- No calendar deadline for trust; access/challenge credentials have separate bounded TTLs.
CREATE TABLE IF NOT EXISTS p22_stage26.iam_session_families (
 family_id text PRIMARY KEY,
 uid text NOT NULL,
 iid text NOT NULL,
 trust_revision bigint NOT NULL CHECK (trust_revision>0),
 installation_generation bigint NOT NULL CHECK (installation_generation>=0),
 user_generation bigint NOT NULL CHECK (user_generation>0),
 key_version bigint NOT NULL CHECK (key_version>0),
 resume_digest text NOT NULL UNIQUE CHECK (resume_digest ~ '^[0-9a-f]{64}$'),
 created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
 revoked_at timestamptz,
 FOREIGN KEY (uid,iid) REFERENCES p22_stage26.iam_trust_links(uid,iid)
);
-- Even SHARED PRO has one active session family per installation.
CREATE UNIQUE INDEX IF NOT EXISTS iam_one_active_family
 ON p22_stage26.iam_session_families(iid) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS iam_families_user_installation ON p22_stage26.iam_session_families(uid,iid);
CREATE TABLE IF NOT EXISTS p22_stage26.iam_policy_versions (
 product text NOT NULL CHECK (product IN ('MASTER','CLIENT','PRO')),
 revision bigint NOT NULL CHECK (revision>0),
 policy jsonb NOT NULL CHECK (jsonb_typeof(policy)='object'),
 active boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(product,revision)
);
CREATE UNIQUE INDEX IF NOT EXISTS iam_one_active_policy
 ON p22_stage26.iam_policy_versions(product) WHERE active;
-- Minimal audit metadata; never store credentials, signed proofs or therapeutic payloads.
CREATE TABLE IF NOT EXISTS p22_stage26.iam_security_events (
 event_id text PRIMARY KEY,
 event_type text NOT NULL CHECK (length(event_type)>0),
 actor_uid text REFERENCES p22_stage26.identities(uid),
 subject_uid text REFERENCES p22_stage26.identities(uid),
 iid text REFERENCES p22_stage26.installations(iid),
 reason_code text NOT NULL CHECK (length(reason_code)>0),
 occurred_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS iam_security_events_subject ON p22_stage26.iam_security_events(subject_uid,occurred_at);
CREATE INDEX IF NOT EXISTS iam_security_events_installation ON p22_stage26.iam_security_events(iid,occurred_at);
COMMIT;
