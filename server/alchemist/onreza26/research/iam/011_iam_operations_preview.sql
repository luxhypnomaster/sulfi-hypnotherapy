-- Caller owns the transaction; never run outside an isolated controlled migration/restore.
-- Isolated candidate: 011 requires 005/006/007 and 009/010.
-- No activation in runtime schema manifest. Existing admission/plan rows remain authoritative.
CREATE TABLE IF NOT EXISTS p22_stage26.iam_download_bindings (
 uid text NOT NULL,
 iid text NOT NULL,
 operation_id text NOT NULL,
 package_operation_id text,
 plan_operation_id text,
 snapshot_id text NOT NULL REFERENCES p22_stage26.snapshots(id),
 manifest_hash text CHECK(manifest_hash ~ '^[0-9a-f]{64}$'),
 plan_hash text CHECK(plan_hash ~ '^[0-9a-f]{64}$'),
 trust_revision bigint NOT NULL CHECK(trust_revision>0),
 user_generation bigint NOT NULL CHECK(user_generation>0),
 installation_generation bigint NOT NULL CHECK(installation_generation>0),
 key_version bigint NOT NULL CHECK(key_version>0),
 admitted_at bigint NOT NULL CHECK(admitted_at>=0),
 PRIMARY KEY(uid,iid,operation_id),
 FOREIGN KEY(uid,iid) REFERENCES p22_stage26.iam_trust_links(uid,iid),
 FOREIGN KEY(uid,iid,package_operation_id) REFERENCES p22_stage26.package_admissions(uid,iid,operation_id),
 FOREIGN KEY(uid,iid,plan_operation_id) REFERENCES p22_stage26.v2_plans(uid,iid,operation_id),
 CHECK(package_operation_id IS NOT NULL OR plan_operation_id IS NOT NULL),
 CHECK(package_operation_id IS NULL OR package_operation_id=operation_id),
 CHECK(plan_operation_id IS NULL OR plan_operation_id=operation_id),
 CHECK((package_operation_id IS NULL)=(manifest_hash IS NULL)),
 CHECK((plan_operation_id IS NULL)=(plan_hash IS NULL))
);
CREATE INDEX IF NOT EXISTS iam_download_bindings_installation ON p22_stage26.iam_download_bindings(iid);
-- Explicit security takedowns, not ordinary catalog unpublishing/entitlement changes.
-- Persist indefinitely pending a separate audited remediation policy.
CREATE TABLE IF NOT EXISTS p22_stage26.iam_content_denials (
 pin_kind text NOT NULL CHECK(pin_kind IN ('SNAPSHOT','ROOT','BLOB')),
 pin_hash text NOT NULL CHECK(pin_hash ~ '^[0-9a-f]{64}$'),
 security_revision bigint NOT NULL REFERENCES p22_stage26.iam_security_events(security_revision),
 reason_code text NOT NULL CHECK(length(reason_code)>0),
 denied_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(pin_kind,pin_hash)
);
