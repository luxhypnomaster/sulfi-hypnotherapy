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
 -- Provenance of a server-verified product/key binding, not client declarations.
 verification_method text NOT NULL CHECK(length(verification_method) BETWEEN 1 AND 64),
 verification_policy_revision bigint NOT NULL CHECK(verification_policy_revision>0),
 package_name text NOT NULL CHECK(length(package_name) BETWEEN 1 AND 255),
 signer_sha256 text NOT NULL CHECK(signer_sha256 ~ '^[0-9a-f]{64} (device_mode='PERSONAL' OR product='PRO'),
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
 -- NULL for non-authoritative audit events; authoritative mutations allocate a
 -- monotonically increasing revision in the same transaction, not on normal refresh.
 security_revision bigint UNIQUE CHECK(security_revision>0),
 actor_uid text REFERENCES p22_stage26.identities(uid),
 subject_uid text REFERENCES p22_stage26.identities(uid),
 iid text REFERENCES p22_stage26.installations(iid),
 reason_code text NOT NULL CHECK (length(reason_code)>0),
 occurred_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS iam_security_events_subject ON p22_stage26.iam_security_events(subject_uid,occurred_at);
CREATE INDEX IF NOT EXISTS iam_security_events_installation ON p22_stage26.iam_security_events(iid,occurred_at);
-- Shared authority highwater, allocated transactionally on actual security mutations.
-- Initialization and authoritative reconciliation are application/restore operations.
CREATE TABLE IF NOT EXISTS p22_stage26.iam_security_state (
 scope text PRIMARY KEY CHECK(scope='global'),
 revision bigint NOT NULL CHECK(revision>=0),
 updated_at timestamptz NOT NULL
);
-- Initial registration/link challenge: server-issued prior to Google proof and
-- attestation, no FK to an installation that may not yet exist. Never restored.
-- A future issuer must rate limit unauthenticated calls before inserting.
CREATE TABLE IF NOT EXISTS p22_stage26.iam_enrollment_challenges (
 challenge_id text PRIMARY KEY CHECK(challenge_id ~ '^[A-Za-z0-9_-]{43} Rows are ephemeral; restore creates an empty table.
-- Caller must rate-limit issuance, use a cryptographic random nonce/id and enforce short TTL.
CREATE TABLE IF NOT EXISTS p22_stage26.iam_resume_challenges (
 challenge_id text PRIMARY KEY CHECK(challenge_id ~ '^[A-Za-z0-9_-]{43}),
 family_id text NOT NULL REFERENCES p22_stage26.iam_session_families(family_id),
 nonce text NOT NULL CHECK(nonce ~ '^[A-Za-z0-9_-]{43}),
 environment text NOT NULL,
 audience text NOT NULL,
 key_version bigint NOT NULL CHECK(key_version>0),
 created_at bigint NOT NULL CHECK(created_at>=0),
 expires_at bigint NOT NULL CHECK(expires_at>created_at AND expires_at-created_at<=120),
 consumed_at bigint CHECK(consumed_at>=created_at AND consumed_at<expires_at)
);
CREATE INDEX IF NOT EXISTS iam_resume_challenges_expiry ON p22_stage26.iam_resume_challenges(expires_at);
CREATE UNIQUE INDEX IF NOT EXISTS iam_resume_challenges_family ON p22_stage26.iam_resume_challenges(family_id);
-- Associate future short-lived existing P22 sessions with a family. Both owner bindings
-- must agree, not just the opaque IDs. Legacy sessions are never silently upgraded.
CREATE UNIQUE INDEX IF NOT EXISTS iam_family_owner_binding
 ON p22_stage26.iam_session_families(family_id,uid,iid);
CREATE UNIQUE INDEX IF NOT EXISTS iam_session_owner_binding
 ON p22_stage26.sessions(sid,uid,iid);
CREATE TABLE IF NOT EXISTS p22_stage26.iam_access_bindings (
 sid text PRIMARY KEY,
 family_id text NOT NULL,
 uid text NOT NULL,
 iid text NOT NULL,
 FOREIGN KEY(sid,uid,iid) REFERENCES p22_stage26.sessions(sid,uid,iid),
 FOREIGN KEY(family_id,uid,iid) REFERENCES p22_stage26.iam_session_families(family_id,uid,iid)
);
CREATE INDEX IF NOT EXISTS iam_access_bindings_family ON p22_stage26.iam_access_bindings(family_id);
-- Preserve the immutable product association across later key maintenance.
CREATE OR REPLACE FUNCTION p22_stage26.iam_keep_product() RETURNS trigger
 LANGUAGE plpgsql AS $ BEGIN
 IF NEW.iid IS DISTINCT FROM OLD.iid OR NEW.product IS DISTINCT FROM OLD.product THEN
  RAISE EXCEPTION 'IAM_INSTALLATION_PRODUCT_IMMUTABLE';
 END IF;
 RETURN NEW;
 END $;
DROP TRIGGER IF EXISTS iam_keep_product ON p22_stage26.iam_installation_identity;
CREATE TRIGGER iam_keep_product BEFORE UPDATE ON p22_stage26.iam_installation_identity
 FOR EACH ROW EXECUTE FUNCTION p22_stage26.iam_keep_product();
COMMIT;
),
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
-- Session-bound one-use challenges. Rows are ephemeral; restore creates an empty table.
-- Caller must rate-limit issuance, use a cryptographic random nonce/id and enforce short TTL.
CREATE TABLE IF NOT EXISTS p22_stage26.iam_resume_challenges (
 challenge_id text PRIMARY KEY CHECK(challenge_id ~ '^[A-Za-z0-9_-]{43}),
 family_id text NOT NULL REFERENCES p22_stage26.iam_session_families(family_id),
 nonce text NOT NULL CHECK(nonce ~ '^[A-Za-z0-9_-]{43}),
 environment text NOT NULL,
 audience text NOT NULL,
 key_version bigint NOT NULL CHECK(key_version>0),
 created_at bigint NOT NULL CHECK(created_at>=0),
 expires_at bigint NOT NULL CHECK(expires_at>created_at AND expires_at-created_at<=120),
 consumed_at bigint CHECK(consumed_at>=created_at AND consumed_at<expires_at)
);
CREATE INDEX IF NOT EXISTS iam_resume_challenges_expiry ON p22_stage26.iam_resume_challenges(expires_at);
CREATE UNIQUE INDEX IF NOT EXISTS iam_resume_challenges_family ON p22_stage26.iam_resume_challenges(family_id);
-- Associate future short-lived existing P22 sessions with a family. Both owner bindings
-- must agree, not just the opaque IDs. Legacy sessions are never silently upgraded.
CREATE UNIQUE INDEX IF NOT EXISTS iam_family_owner_binding
 ON p22_stage26.iam_session_families(family_id,uid,iid);
CREATE UNIQUE INDEX IF NOT EXISTS iam_session_owner_binding
 ON p22_stage26.sessions(sid,uid,iid);
CREATE TABLE IF NOT EXISTS p22_stage26.iam_access_bindings (
 sid text PRIMARY KEY,
 family_id text NOT NULL,
 uid text NOT NULL,
 iid text NOT NULL,
 FOREIGN KEY(sid,uid,iid) REFERENCES p22_stage26.sessions(sid,uid,iid),
 FOREIGN KEY(family_id,uid,iid) REFERENCES p22_stage26.iam_session_families(family_id,uid,iid)
);
CREATE INDEX IF NOT EXISTS iam_access_bindings_family ON p22_stage26.iam_access_bindings(family_id);
-- Preserve the immutable product association across later key maintenance.
CREATE OR REPLACE FUNCTION p22_stage26.iam_keep_product() RETURNS trigger
 LANGUAGE plpgsql AS $ BEGIN
 IF NEW.iid IS DISTINCT FROM OLD.iid OR NEW.product IS DISTINCT FROM OLD.product THEN
  RAISE EXCEPTION 'IAM_INSTALLATION_PRODUCT_IMMUTABLE';
 END IF;
 RETURN NEW;
 END $;
DROP TRIGGER IF EXISTS iam_keep_product ON p22_stage26.iam_installation_identity;
CREATE TRIGGER iam_keep_product BEFORE UPDATE ON p22_stage26.iam_installation_identity
 FOR EACH ROW EXECUTE FUNCTION p22_stage26.iam_keep_product();
COMMIT;
),
 nonce text NOT NULL UNIQUE CHECK(nonce ~ '^[A-Za-z0-9_-]{43} Rows are ephemeral; restore creates an empty table.
-- Caller must rate-limit issuance, use a cryptographic random nonce/id and enforce short TTL.
CREATE TABLE IF NOT EXISTS p22_stage26.iam_resume_challenges (
 challenge_id text PRIMARY KEY CHECK(challenge_id ~ '^[A-Za-z0-9_-]{43}),
 family_id text NOT NULL REFERENCES p22_stage26.iam_session_families(family_id),
 nonce text NOT NULL CHECK(nonce ~ '^[A-Za-z0-9_-]{43}),
 environment text NOT NULL,
 audience text NOT NULL,
 key_version bigint NOT NULL CHECK(key_version>0),
 created_at bigint NOT NULL CHECK(created_at>=0),
 expires_at bigint NOT NULL CHECK(expires_at>created_at AND expires_at-created_at<=120),
 consumed_at bigint CHECK(consumed_at>=created_at AND consumed_at<expires_at)
);
CREATE INDEX IF NOT EXISTS iam_resume_challenges_expiry ON p22_stage26.iam_resume_challenges(expires_at);
CREATE UNIQUE INDEX IF NOT EXISTS iam_resume_challenges_family ON p22_stage26.iam_resume_challenges(family_id);
-- Associate future short-lived existing P22 sessions with a family. Both owner bindings
-- must agree, not just the opaque IDs. Legacy sessions are never silently upgraded.
CREATE UNIQUE INDEX IF NOT EXISTS iam_family_owner_binding
 ON p22_stage26.iam_session_families(family_id,uid,iid);
CREATE UNIQUE INDEX IF NOT EXISTS iam_session_owner_binding
 ON p22_stage26.sessions(sid,uid,iid);
CREATE TABLE IF NOT EXISTS p22_stage26.iam_access_bindings (
 sid text PRIMARY KEY,
 family_id text NOT NULL,
 uid text NOT NULL,
 iid text NOT NULL,
 FOREIGN KEY(sid,uid,iid) REFERENCES p22_stage26.sessions(sid,uid,iid),
 FOREIGN KEY(family_id,uid,iid) REFERENCES p22_stage26.iam_session_families(family_id,uid,iid)
);
CREATE INDEX IF NOT EXISTS iam_access_bindings_family ON p22_stage26.iam_access_bindings(family_id);
-- Preserve the immutable product association across later key maintenance.
CREATE OR REPLACE FUNCTION p22_stage26.iam_keep_product() RETURNS trigger
 LANGUAGE plpgsql AS $ BEGIN
 IF NEW.iid IS DISTINCT FROM OLD.iid OR NEW.product IS DISTINCT FROM OLD.product THEN
  RAISE EXCEPTION 'IAM_INSTALLATION_PRODUCT_IMMUTABLE';
 END IF;
 RETURN NEW;
 END $;
DROP TRIGGER IF EXISTS iam_keep_product ON p22_stage26.iam_installation_identity;
CREATE TRIGGER iam_keep_product BEFORE UPDATE ON p22_stage26.iam_installation_identity
 FOR EACH ROW EXECUTE FUNCTION p22_stage26.iam_keep_product();
COMMIT;
),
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
-- Session-bound one-use challenges. Rows are ephemeral; restore creates an empty table.
-- Caller must rate-limit issuance, use a cryptographic random nonce/id and enforce short TTL.
CREATE TABLE IF NOT EXISTS p22_stage26.iam_resume_challenges (
 challenge_id text PRIMARY KEY CHECK(challenge_id ~ '^[A-Za-z0-9_-]{43}),
 family_id text NOT NULL REFERENCES p22_stage26.iam_session_families(family_id),
 nonce text NOT NULL CHECK(nonce ~ '^[A-Za-z0-9_-]{43}),
 environment text NOT NULL,
 audience text NOT NULL,
 key_version bigint NOT NULL CHECK(key_version>0),
 created_at bigint NOT NULL CHECK(created_at>=0),
 expires_at bigint NOT NULL CHECK(expires_at>created_at AND expires_at-created_at<=120),
 consumed_at bigint CHECK(consumed_at>=created_at AND consumed_at<expires_at)
);
CREATE INDEX IF NOT EXISTS iam_resume_challenges_expiry ON p22_stage26.iam_resume_challenges(expires_at);
CREATE UNIQUE INDEX IF NOT EXISTS iam_resume_challenges_family ON p22_stage26.iam_resume_challenges(family_id);
-- Associate future short-lived existing P22 sessions with a family. Both owner bindings
-- must agree, not just the opaque IDs. Legacy sessions are never silently upgraded.
CREATE UNIQUE INDEX IF NOT EXISTS iam_family_owner_binding
 ON p22_stage26.iam_session_families(family_id,uid,iid);
CREATE UNIQUE INDEX IF NOT EXISTS iam_session_owner_binding
 ON p22_stage26.sessions(sid,uid,iid);
CREATE TABLE IF NOT EXISTS p22_stage26.iam_access_bindings (
 sid text PRIMARY KEY,
 family_id text NOT NULL,
 uid text NOT NULL,
 iid text NOT NULL,
 FOREIGN KEY(sid,uid,iid) REFERENCES p22_stage26.sessions(sid,uid,iid),
 FOREIGN KEY(family_id,uid,iid) REFERENCES p22_stage26.iam_session_families(family_id,uid,iid)
);
CREATE INDEX IF NOT EXISTS iam_access_bindings_family ON p22_stage26.iam_access_bindings(family_id);
-- Preserve the immutable product association across later key maintenance.
CREATE OR REPLACE FUNCTION p22_stage26.iam_keep_product() RETURNS trigger
 LANGUAGE plpgsql AS $ BEGIN
 IF NEW.iid IS DISTINCT FROM OLD.iid OR NEW.product IS DISTINCT FROM OLD.product THEN
  RAISE EXCEPTION 'IAM_INSTALLATION_PRODUCT_IMMUTABLE';
 END IF;
 RETURN NEW;
 END $;
DROP TRIGGER IF EXISTS iam_keep_product ON p22_stage26.iam_installation_identity;
CREATE TRIGGER iam_keep_product BEFORE UPDATE ON p22_stage26.iam_installation_identity
 FOR EACH ROW EXECUTE FUNCTION p22_stage26.iam_keep_product();
COMMIT;
),
 purpose text NOT NULL CHECK(purpose IN ('REGISTER','LINK')),
 proposed_iid text NOT NULL,
 requested_product text NOT NULL CHECK(requested_product IN ('MASTER','CLIENT','PRO')),
 environment text NOT NULL,
 audience text NOT NULL,
 existing_key_version bigint CHECK(existing_key_version>0),
 created_at bigint NOT NULL CHECK(created_at>=0),
 expires_at bigint NOT NULL CHECK(expires_at>created_at AND expires_at-created_at<=600),
 consumed_at bigint CHECK(consumed_at>=created_at AND consumed_at<expires_at),
 CHECK ((purpose='LINK')=(existing_key_version IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS iam_enrollment_challenges_expiry ON p22_stage26.iam_enrollment_challenges(expires_at);
CREATE INDEX IF NOT EXISTS iam_enrollment_challenges_iid ON p22_stage26.iam_enrollment_challenges(proposed_iid);
-- Session-bound one-use challenges. Rows are ephemeral; restore creates an empty table.
-- Caller must rate-limit issuance, use a cryptographic random nonce/id and enforce short TTL.
CREATE TABLE IF NOT EXISTS p22_stage26.iam_resume_challenges (
 challenge_id text PRIMARY KEY CHECK(challenge_id ~ '^[A-Za-z0-9_-]{43}),
 family_id text NOT NULL REFERENCES p22_stage26.iam_session_families(family_id),
 nonce text NOT NULL CHECK(nonce ~ '^[A-Za-z0-9_-]{43}),
 environment text NOT NULL,
 audience text NOT NULL,
 key_version bigint NOT NULL CHECK(key_version>0),
 created_at bigint NOT NULL CHECK(created_at>=0),
 expires_at bigint NOT NULL CHECK(expires_at>created_at AND expires_at-created_at<=120),
 consumed_at bigint CHECK(consumed_at>=created_at AND consumed_at<expires_at)
);
CREATE INDEX IF NOT EXISTS iam_resume_challenges_expiry ON p22_stage26.iam_resume_challenges(expires_at);
CREATE UNIQUE INDEX IF NOT EXISTS iam_resume_challenges_family ON p22_stage26.iam_resume_challenges(family_id);
-- Associate future short-lived existing P22 sessions with a family. Both owner bindings
-- must agree, not just the opaque IDs. Legacy sessions are never silently upgraded.
CREATE UNIQUE INDEX IF NOT EXISTS iam_family_owner_binding
 ON p22_stage26.iam_session_families(family_id,uid,iid);
CREATE UNIQUE INDEX IF NOT EXISTS iam_session_owner_binding
 ON p22_stage26.sessions(sid,uid,iid);
CREATE TABLE IF NOT EXISTS p22_stage26.iam_access_bindings (
 sid text PRIMARY KEY,
 family_id text NOT NULL,
 uid text NOT NULL,
 iid text NOT NULL,
 FOREIGN KEY(sid,uid,iid) REFERENCES p22_stage26.sessions(sid,uid,iid),
 FOREIGN KEY(family_id,uid,iid) REFERENCES p22_stage26.iam_session_families(family_id,uid,iid)
);
CREATE INDEX IF NOT EXISTS iam_access_bindings_family ON p22_stage26.iam_access_bindings(family_id);
-- Preserve the immutable product association across later key maintenance.
CREATE OR REPLACE FUNCTION p22_stage26.iam_keep_product() RETURNS trigger
 LANGUAGE plpgsql AS $ BEGIN
 IF NEW.iid IS DISTINCT FROM OLD.iid OR NEW.product IS DISTINCT FROM OLD.product THEN
  RAISE EXCEPTION 'IAM_INSTALLATION_PRODUCT_IMMUTABLE';
 END IF;
 RETURN NEW;
 END $;
DROP TRIGGER IF EXISTS iam_keep_product ON p22_stage26.iam_installation_identity;
CREATE TRIGGER iam_keep_product BEFORE UPDATE ON p22_stage26.iam_installation_identity
 FOR EACH ROW EXECUTE FUNCTION p22_stage26.iam_keep_product();
COMMIT;
),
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
-- Session-bound one-use challenges. Rows are ephemeral; restore creates an empty table.
-- Caller must rate-limit issuance, use a cryptographic random nonce/id and enforce short TTL.
CREATE TABLE IF NOT EXISTS p22_stage26.iam_resume_challenges (
 challenge_id text PRIMARY KEY CHECK(challenge_id ~ '^[A-Za-z0-9_-]{43}),
 family_id text NOT NULL REFERENCES p22_stage26.iam_session_families(family_id),
 nonce text NOT NULL CHECK(nonce ~ '^[A-Za-z0-9_-]{43}),
 environment text NOT NULL,
 audience text NOT NULL,
 key_version bigint NOT NULL CHECK(key_version>0),
 created_at bigint NOT NULL CHECK(created_at>=0),
 expires_at bigint NOT NULL CHECK(expires_at>created_at AND expires_at-created_at<=120),
 consumed_at bigint CHECK(consumed_at>=created_at AND consumed_at<expires_at)
);
CREATE INDEX IF NOT EXISTS iam_resume_challenges_expiry ON p22_stage26.iam_resume_challenges(expires_at);
CREATE UNIQUE INDEX IF NOT EXISTS iam_resume_challenges_family ON p22_stage26.iam_resume_challenges(family_id);
-- Associate future short-lived existing P22 sessions with a family. Both owner bindings
-- must agree, not just the opaque IDs. Legacy sessions are never silently upgraded.
CREATE UNIQUE INDEX IF NOT EXISTS iam_family_owner_binding
 ON p22_stage26.iam_session_families(family_id,uid,iid);
CREATE UNIQUE INDEX IF NOT EXISTS iam_session_owner_binding
 ON p22_stage26.sessions(sid,uid,iid);
CREATE TABLE IF NOT EXISTS p22_stage26.iam_access_bindings (
 sid text PRIMARY KEY,
 family_id text NOT NULL,
 uid text NOT NULL,
 iid text NOT NULL,
 FOREIGN KEY(sid,uid,iid) REFERENCES p22_stage26.sessions(sid,uid,iid),
 FOREIGN KEY(family_id,uid,iid) REFERENCES p22_stage26.iam_session_families(family_id,uid,iid)
);
CREATE INDEX IF NOT EXISTS iam_access_bindings_family ON p22_stage26.iam_access_bindings(family_id);
-- Preserve the immutable product association across later key maintenance.
CREATE OR REPLACE FUNCTION p22_stage26.iam_keep_product() RETURNS trigger
 LANGUAGE plpgsql AS $ BEGIN
 IF NEW.iid IS DISTINCT FROM OLD.iid OR NEW.product IS DISTINCT FROM OLD.product THEN
  RAISE EXCEPTION 'IAM_INSTALLATION_PRODUCT_IMMUTABLE';
 END IF;
 RETURN NEW;
 END $;
DROP TRIGGER IF EXISTS iam_keep_product ON p22_stage26.iam_installation_identity;
CREATE TRIGGER iam_keep_product BEFORE UPDATE ON p22_stage26.iam_installation_identity
 FOR EACH ROW EXECUTE FUNCTION p22_stage26.iam_keep_product();
COMMIT;
