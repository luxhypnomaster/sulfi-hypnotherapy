-- Protected provider references and durable file receipts for an exact admission.
CREATE TABLE IF NOT EXISTS p22_stage26.package_media (
 uid text NOT NULL,
 iid text NOT NULL,
 operation_id text NOT NULL,
 sha256 text NOT NULL,
 drive_file_id text,
 encrypted_session text,
 verified boolean NOT NULL DEFAULT false,
 delivered_offset bigint NOT NULL DEFAULT 0 CHECK(delivered_offset >= 0),
 PRIMARY KEY(uid,iid,operation_id,sha256),
 FOREIGN KEY(uid,iid,operation_id) REFERENCES p22_stage26.package_admissions(uid,iid,operation_id)
);
CREATE TABLE IF NOT EXISTS p22_stage26.published_media (
 content_id text NOT NULL,
 revision_id text NOT NULL,
 sha256 text NOT NULL,
 byte_length bigint NOT NULL CHECK(byte_length > 0),
 mime text NOT NULL,
 drive_file_id text NOT NULL,
 PRIMARY KEY(content_id,revision_id)
);
CREATE TABLE IF NOT EXISTS p22_stage26.catalog_media_revisions (
 content_id text NOT NULL,
 revision_id text NOT NULL,
 fingerprint text NOT NULL,
 PRIMARY KEY(content_id,revision_id)
);
