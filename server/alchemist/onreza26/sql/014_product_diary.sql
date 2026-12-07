-- 014: independent author diary (S3/C2). ContentLinks live in immutable revision documents.
-- Schedule visibility is server-derived, not a local clock grant; no automatic default config row.
-- Source only; explicit future migration admission required. No seed, grant, or runtime effect.
-- Application validation/current IAM proof, immutable write discipline and archive qualification remain mandatory.

CREATE TABLE p22_stage26.product_diary_entries (
 scope text NOT NULL,
 entry_id text NOT NULL,
 owner_uid text NOT NULL,
 current_revision text NOT NULL,
 etag text NOT NULL,
 status text NOT NULL,
 CONSTRAINT product_diary_entries_pk PRIMARY KEY (scope, entry_id),
 CONSTRAINT product_diary_entries_owner FOREIGN KEY (owner_uid) REFERENCES p22_stage26.identities(uid),
 CONSTRAINT product_diary_entries_scope_c1 CHECK (scope = 'client:public'::text),
 CONSTRAINT product_diary_entries_entry_id_c1 CHECK (entry_id ~ '^[A-Za-z0-9_-]{1,128}$'::text),
 CONSTRAINT product_diary_entries_owner_uid_c1 CHECK (owner_uid ~ '^[A-Za-z0-9_-]{1,128}$'::text),
 CONSTRAINT product_diary_entries_current_revision_c1 CHECK (current_revision ~ '^[a-f0-9]{64}$'::text),
 CONSTRAINT product_diary_entries_etag_c1 CHECK (etag ~ '^[a-f0-9]{64}$'::text),
 CONSTRAINT product_diary_entries_status_c1 CHECK (status = ANY (ARRAY['draft'::text, 'published'::text, 'unpublished'::text, 'deleted'::text]))
);

CREATE TABLE p22_stage26.product_diary_revisions (
 scope text NOT NULL,
 entry_id text NOT NULL,
 revision_id text NOT NULL,
 document_hash text NOT NULL,
 etag text NOT NULL,
 status text NOT NULL,
 visibility text NOT NULL,
 document jsonb NOT NULL,
 publication jsonb NOT NULL,
 created_ms bigint NOT NULL,
 committed_ms bigint NOT NULL,
 activated_ms bigint NOT NULL,
 valid_until_ms bigint,
 activation_cycle_id text NOT NULL,
 author_closed boolean NOT NULL,
 supersedes_revision text,
 CONSTRAINT product_diary_revisions_pk PRIMARY KEY (scope, entry_id, revision_id),
 CONSTRAINT product_diary_revisions_entry_state UNIQUE (scope, entry_id, revision_id, etag, status),
 CONSTRAINT product_diary_revisions_entry FOREIGN KEY (scope, entry_id) REFERENCES p22_stage26.product_diary_entries(scope, entry_id),
 CONSTRAINT product_diary_revisions_supersedes FOREIGN KEY (scope, entry_id, supersedes_revision) REFERENCES p22_stage26.product_diary_revisions(scope, entry_id, revision_id) DEFERRABLE INITIALLY DEFERRED,
 CONSTRAINT product_diary_revisions_expiry CHECK (valid_until_ms > activated_ms),
 CONSTRAINT product_diary_revisions_commit_order CHECK (committed_ms >= created_ms),
 CONSTRAINT product_diary_revisions_scope_c1 CHECK (scope = 'client:public'::text),
 CONSTRAINT product_diary_revisions_entry_id_c1 CHECK (entry_id ~ '^[A-Za-z0-9_-]{1,128}$'::text),
 CONSTRAINT product_diary_revisions_revision_id_c1 CHECK (revision_id ~ '^[a-f0-9]{64}$'::text),
 CONSTRAINT product_diary_revisions_document_hash_c1 CHECK (document_hash ~ '^[a-f0-9]{64}$'::text),
 CONSTRAINT product_diary_revisions_etag_c1 CHECK (etag ~ '^[a-f0-9]{64}$'::text),
 CONSTRAINT product_diary_revisions_status_c1 CHECK (status = ANY (ARRAY['draft'::text, 'published'::text, 'unpublished'::text, 'deleted'::text])),
 CONSTRAINT product_diary_revisions_visibility_c1 CHECK (visibility = ANY (ARRAY['public'::text, 'private'::text])),
 CONSTRAINT product_diary_revisions_document_c1 CHECK (jsonb_typeof(document) = 'object'::text),
 CONSTRAINT product_diary_revisions_publication_c1 CHECK (jsonb_typeof(publication) = 'object'::text),
 CONSTRAINT product_diary_revisions_created_ms_c1 CHECK (created_ms >= 1),
 CONSTRAINT product_diary_revisions_created_ms_c2 CHECK (created_ms <= '9007199254740991'::bigint),
 CONSTRAINT product_diary_revisions_committed_ms_c1 CHECK (committed_ms >= 1),
 CONSTRAINT product_diary_revisions_committed_ms_c2 CHECK (committed_ms <= '9007199254740991'::bigint),
 CONSTRAINT product_diary_revisions_activated_ms_c1 CHECK (activated_ms >= 1),
 CONSTRAINT product_diary_revisions_activated_ms_c2 CHECK (activated_ms <= '9007199254740991'::bigint),
 CONSTRAINT product_diary_revisions_valid_until_ms_c1 CHECK (valid_until_ms >= 1),
 CONSTRAINT product_diary_revisions_valid_until_ms_c2 CHECK (valid_until_ms <= '9007199254740991'::bigint),
 CONSTRAINT product_diary_revisions_activation_cycle_id_c1 CHECK (activation_cycle_id ~ '^[A-Za-z0-9_-]{1,128}$'::text),
 CONSTRAINT product_diary_revisions_supersedes_revision_c1 CHECK (supersedes_revision ~ '^[a-f0-9]{64}$'::text)
);

CREATE TABLE p22_stage26.product_diary_media_refs (
 scope text NOT NULL,
 entry_id text NOT NULL,
 revision_id text NOT NULL,
 block_id text NOT NULL,
 logical_id text NOT NULL,
 media_revision_id text NOT NULL,
 sha256 text NOT NULL,
 byte_length bigint NOT NULL,
 mime text NOT NULL,
 receipt_ref text NOT NULL,
 CONSTRAINT product_diary_media_refs_pk PRIMARY KEY (scope, entry_id, revision_id, block_id),
 CONSTRAINT product_diary_media_refs_revision FOREIGN KEY (scope, entry_id, revision_id) REFERENCES p22_stage26.product_diary_revisions(scope, entry_id, revision_id),
 CONSTRAINT product_diary_media_refs_scope_c1 CHECK (scope = 'client:public'::text),
 CONSTRAINT product_diary_media_refs_entry_id_c1 CHECK (entry_id ~ '^[A-Za-z0-9_-]{1,128}$'::text),
 CONSTRAINT product_diary_media_refs_revision_id_c1 CHECK (revision_id ~ '^[a-f0-9]{64}$'::text),
 CONSTRAINT product_diary_media_refs_block_id_c1 CHECK (block_id ~ '^[A-Za-z0-9_-]{1,128}$'::text),
 CONSTRAINT product_diary_media_refs_logical_id_c1 CHECK (logical_id ~ '^[A-Za-z0-9_-]{1,128}$'::text),
 CONSTRAINT product_diary_media_refs_media_revision_id_c1 CHECK (media_revision_id ~ '^[a-f0-9]{64}$'::text),
 CONSTRAINT product_diary_media_refs_sha256_c1 CHECK (sha256 ~ '^[a-f0-9]{64}$'::text),
 CONSTRAINT product_diary_media_refs_byte_length_c1 CHECK (byte_length >= 1),
 CONSTRAINT product_diary_media_refs_byte_length_c2 CHECK (byte_length <= '9007199254740991'::bigint),
 CONSTRAINT product_diary_media_refs_mime_c1 CHECK (mime = ANY (ARRAY['audio/mpeg'::text, 'audio/mp4'::text, 'audio/aac'::text, 'audio/wav'::text, 'audio/ogg'::text, 'video/mp4'::text, 'video/webm'::text, 'video/quicktime'::text, 'image/png'::text, 'image/jpeg'::text, 'image/webp'::text])),
 CONSTRAINT product_diary_media_refs_receipt_ref_c1 CHECK (receipt_ref ~ '^[A-Za-z0-9_:/.-]{1,512}$'::text)
);

CREATE TABLE p22_stage26.product_diary_feed_head (
 scope text NOT NULL,
 feed_revision bigint NOT NULL,
 CONSTRAINT product_diary_feed_head_pk PRIMARY KEY (scope),
 CONSTRAINT product_diary_feed_head_scope_c1 CHECK (scope = 'client:public'::text),
 CONSTRAINT product_diary_feed_head_feed_revision_c1 CHECK (feed_revision >= 1),
 CONSTRAINT product_diary_feed_head_feed_revision_c2 CHECK (feed_revision <= '9007199254740991'::bigint)
);

CREATE TABLE p22_stage26.product_diary_feed_changes (
 scope text NOT NULL,
 feed_revision bigint NOT NULL,
 entry_id text NOT NULL,
 revision_id text,
 change_kind text NOT NULL,
 reason_code text,
 observed_ms bigint NOT NULL,
 CONSTRAINT product_diary_feed_changes_pk PRIMARY KEY (scope, feed_revision, entry_id),
 CONSTRAINT product_diary_feed_changes_head FOREIGN KEY (scope) REFERENCES p22_stage26.product_diary_feed_head(scope),
 CONSTRAINT product_diary_feed_changes_entry FOREIGN KEY (scope, entry_id) REFERENCES p22_stage26.product_diary_entries(scope, entry_id),
 CONSTRAINT product_diary_feed_changes_revision FOREIGN KEY (scope, entry_id, revision_id) REFERENCES p22_stage26.product_diary_revisions(scope, entry_id, revision_id),
 CONSTRAINT product_diary_feed_changes_revision_kind CHECK ((change_kind = 'UPSERT'::text) = (revision_id IS NOT NULL)),
 CONSTRAINT product_diary_feed_changes_reason_kind CHECK ((change_kind = 'TOMBSTONE'::text) = (reason_code IS NOT NULL)),
 CONSTRAINT product_diary_feed_changes_scope_c1 CHECK (scope = 'client:public'::text),
 CONSTRAINT product_diary_feed_changes_feed_revision_c1 CHECK (feed_revision >= 1),
 CONSTRAINT product_diary_feed_changes_feed_revision_c2 CHECK (feed_revision <= '9007199254740991'::bigint),
 CONSTRAINT product_diary_feed_changes_entry_id_c1 CHECK (entry_id ~ '^[A-Za-z0-9_-]{1,128}$'::text),
 CONSTRAINT product_diary_feed_changes_revision_id_c1 CHECK (revision_id ~ '^[a-f0-9]{64}$'::text),
 CONSTRAINT product_diary_feed_changes_change_kind_c1 CHECK (change_kind = ANY (ARRAY['UPSERT'::text, 'TOMBSTONE'::text])),
 CONSTRAINT product_diary_feed_changes_reason_code_c1 CHECK (reason_code ~ '^[A-Za-z0-9_-]{1,128}$'::text),
 CONSTRAINT product_diary_feed_changes_observed_ms_c1 CHECK (observed_ms >= 1),
 CONSTRAINT product_diary_feed_changes_observed_ms_c2 CHECK (observed_ms <= '9007199254740991'::bigint)
);

CREATE TABLE p22_stage26.product_diary_config (
 scope text NOT NULL,
 config_revision bigint NOT NULL,
 config_hash text NOT NULL,
 vitrine_config jsonb NOT NULL,
 CONSTRAINT product_diary_config_pk PRIMARY KEY (scope),
 CONSTRAINT product_diary_config_scope_c1 CHECK (scope = 'client:public'::text),
 CONSTRAINT product_diary_config_config_revision_c1 CHECK (config_revision >= 1),
 CONSTRAINT product_diary_config_config_revision_c2 CHECK (config_revision <= '9007199254740991'::bigint),
 CONSTRAINT product_diary_config_config_hash_c1 CHECK (config_hash ~ '^[a-f0-9]{64}$'::text),
 CONSTRAINT product_diary_config_vitrine_config_c1 CHECK (jsonb_typeof(vitrine_config) = 'object'::text)
);

CREATE TABLE p22_stage26.product_diary_receipts (
 scope text NOT NULL,
 uid text NOT NULL,
 operation text NOT NULL,
 request_id text NOT NULL,
 fingerprint text NOT NULL,
 result jsonb NOT NULL,
 committed_etag text,
 CONSTRAINT product_diary_receipts_pk PRIMARY KEY (scope, uid, operation, request_id),
 CONSTRAINT product_diary_receipts_identity FOREIGN KEY (uid) REFERENCES p22_stage26.identities(uid),
 CONSTRAINT product_diary_receipts_scope_c1 CHECK (scope = 'client:public'::text),
 CONSTRAINT product_diary_receipts_uid_c1 CHECK (uid ~ '^[A-Za-z0-9_-]{1,128}$'::text),
 CONSTRAINT product_diary_receipts_operation_c1 CHECK (operation = ANY (ARRAY['entry.createDraft'::text, 'entry.patchDraft'::text, 'entry.updateMetadata'::text, 'entry.publish'::text, 'entry.unpublish'::text, 'entry.deleteSoft'::text, 'config.cas'::text])),
 CONSTRAINT product_diary_receipts_request_id_c1 CHECK (request_id ~ '^[A-Za-z0-9_-]{1,128}$'::text),
 CONSTRAINT product_diary_receipts_fingerprint_c1 CHECK (fingerprint ~ '^[a-f0-9]{64}$'::text),
 CONSTRAINT product_diary_receipts_result_c1 CHECK (jsonb_typeof(result) = 'object'::text),
 CONSTRAINT product_diary_receipts_committed_etag_c1 CHECK (committed_etag ~ '^[a-f0-9]{64}$'::text)
);

CREATE TABLE p22_stage26.product_diary_incidents (
 scope text NOT NULL,
 incident_id text NOT NULL,
 kind text NOT NULL,
 observed_ms bigint NOT NULL,
 coverage jsonb NOT NULL,
 source_proof_ref text NOT NULL,
 resolved_ms bigint,
 CONSTRAINT product_diary_incidents_pk PRIMARY KEY (scope, incident_id),
 CONSTRAINT product_diary_incidents_resolved_order CHECK (resolved_ms >= observed_ms),
 CONSTRAINT product_diary_incidents_scope_c1 CHECK (scope = 'client:public'::text),
 CONSTRAINT product_diary_incidents_incident_id_c1 CHECK (incident_id ~ '^[A-Za-z0-9_-]{1,128}$'::text),
 CONSTRAINT product_diary_incidents_kind_c1 CHECK (kind = ANY (ARRAY['PUBLICATION_ERROR'::text, 'SHOWCASE_ERROR'::text])),
 CONSTRAINT product_diary_incidents_observed_ms_c1 CHECK (observed_ms >= 1),
 CONSTRAINT product_diary_incidents_observed_ms_c2 CHECK (observed_ms <= '9007199254740991'::bigint),
 CONSTRAINT product_diary_incidents_coverage_c1 CHECK (jsonb_typeof(coverage) = 'object'::text),
 CONSTRAINT product_diary_incidents_source_proof_ref_c1 CHECK (source_proof_ref ~ '^[A-Za-z0-9_:/.-]{1,512}$'::text),
 CONSTRAINT product_diary_incidents_resolved_ms_c1 CHECK (resolved_ms >= 1),
 CONSTRAINT product_diary_incidents_resolved_ms_c2 CHECK (resolved_ms <= '9007199254740991'::bigint)
);

CREATE INDEX product_diary_incidents_period ON p22_stage26.product_diary_incidents (scope, kind, observed_ms);

ALTER TABLE p22_stage26.product_diary_entries ADD CONSTRAINT product_diary_entries_current_revision FOREIGN KEY (scope, entry_id, current_revision, etag, status) REFERENCES p22_stage26.product_diary_revisions(scope, entry_id, revision_id, etag, status) DEFERRABLE INITIALLY DEFERRED;
