-- Additive, explicit opt-in. Existing admissions and published_media own transport and bytes.
CREATE TABLE IF NOT EXISTS p22_stage26.capsule_proof_jobs (
 uid text NOT NULL REFERENCES p22_stage26.identities(uid),
 iid text NOT NULL REFERENCES p22_stage26.installations(iid),
 request_id text NOT NULL,
 fingerprint text NOT NULL,
 request jsonb NOT NULL,
 role_version bigint NOT NULL,
 installation_generation bigint NOT NULL,
 state text NOT NULL CHECK(state IN ('pending','running','retry','verified','rejected')),
 lease_id text,
 lease_until bigint NOT NULL DEFAULT 0,
 attempts integer NOT NULL DEFAULT 0,
 result jsonb,
 error text,
 PRIMARY KEY(uid,iid,request_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS capsule_proof_single_running ON p22_stage26.capsule_proof_jobs (state) WHERE state='running';
CREATE TABLE IF NOT EXISTS p22_stage26.v2_blobs (
 scope text NOT NULL CHECK(scope='client:public'),
 sha256 text NOT NULL,
 byte_length bigint NOT NULL CHECK(byte_length > 0),
 mime text NOT NULL,
 storage_version text,
 lease jsonb,
 PRIMARY KEY(scope,sha256,byte_length),
 UNIQUE(scope,sha256)
);
CREATE TABLE IF NOT EXISTS p22_stage26.v2_meta (
 scope text NOT NULL CHECK(scope='client:public'),
 content_id text NOT NULL,
 revision_id text NOT NULL,
 sha256 text NOT NULL,
 closure_hash text NOT NULL,
 payload jsonb NOT NULL,
 PRIMARY KEY(scope,content_id,revision_id)
);
CREATE TABLE IF NOT EXISTS p22_stage26.v2_blob_refs (
 scope text NOT NULL,
 content_id text NOT NULL,
 revision_id text NOT NULL,
 sha256 text NOT NULL,
 byte_length bigint NOT NULL,
 PRIMARY KEY(scope,content_id,revision_id,sha256),
 FOREIGN KEY(scope,content_id,revision_id) REFERENCES p22_stage26.v2_meta(scope,content_id,revision_id),
 FOREIGN KEY(scope,sha256,byte_length) REFERENCES p22_stage26.v2_blobs(scope,sha256,byte_length)
);
CREATE TABLE IF NOT EXISTS p22_stage26.v2_plans (
 uid text NOT NULL REFERENCES p22_stage26.identities(uid),
 iid text NOT NULL REFERENCES p22_stage26.installations(iid),
 operation_id text NOT NULL,
 fingerprint text NOT NULL,
 plan_hash text NOT NULL,
 payload jsonb NOT NULL,
 role_version bigint NOT NULL,
 installation_generation bigint NOT NULL,
 cancelled boolean NOT NULL DEFAULT false,
 PRIMARY KEY(uid,iid,operation_id)
);
