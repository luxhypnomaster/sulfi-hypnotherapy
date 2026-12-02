-- Optional P22 administrative and telemetry profile. Existing IDs and grants are unchanged.
CREATE TABLE IF NOT EXISTS p22_stage26.admin_tracking (
 scope text PRIMARY KEY CHECK(scope='client:public'), started_ms bigint NOT NULL CHECK(started_ms>0)
);
CREATE TABLE IF NOT EXISTS p22_stage26.admin_drive_observations (
 binding text PRIMARY KEY, attempt_ms bigint NOT NULL, lease_id text, lease_until_ms bigint NOT NULL,
 success_ms bigint, observations jsonb, error_code text
);
CREATE TABLE IF NOT EXISTS p22_stage26.admin_accounts (
 uid text PRIMARY KEY REFERENCES p22_stage26.identities(uid),
 registered_ms bigint, verified_email_tag text
);
CREATE INDEX IF NOT EXISTS admin_accounts_registered ON p22_stage26.admin_accounts(registered_ms);
CREATE INDEX IF NOT EXISTS admin_accounts_email ON p22_stage26.admin_accounts(verified_email_tag);
CREATE TABLE IF NOT EXISTS p22_stage26.admin_account_rollups (
 issuer text PRIMARY KEY, as_of bigint NOT NULL, dirty boolean NOT NULL,
 accounts integer NOT NULL, new24h integer NOT NULL, new48h integer NOT NULL, new7d integer NOT NULL
);
CREATE TABLE IF NOT EXISTS p22_stage26.admin_transfer_facts (
 uid text REFERENCES p22_stage26.identities(uid), operation_id text, direction text CHECK(direction IN ('upload','download')),
 received_ms bigint NOT NULL, receipt_key text NOT NULL REFERENCES p22_stage26.receipts(key),
 PRIMARY KEY(uid,operation_id,direction)
);
CREATE INDEX IF NOT EXISTS admin_transfers_period ON p22_stage26.admin_transfer_facts(direction,received_ms);
CREATE TABLE IF NOT EXISTS p22_stage26.admin_programs (
 program_id text PRIMARY KEY, author_uid text NOT NULL REFERENCES p22_stage26.identities(uid),
 current_epoch text NOT NULL, rating_revision bigint NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS p22_stage26.admin_program_releases (
 content_id text, revision_id text, program_id text NOT NULL REFERENCES p22_stage26.admin_programs(program_id),
 sha256 text NOT NULL, PRIMARY KEY(content_id,revision_id)
);
CREATE TABLE IF NOT EXISTS p22_stage26.admin_rating_epochs (
 content_id text, revision_id text, epoch_id text, opened_ms bigint NOT NULL,
 PRIMARY KEY(content_id,revision_id,epoch_id),
 FOREIGN KEY(content_id,revision_id) REFERENCES p22_stage26.admin_program_releases(content_id,revision_id)
);
CREATE TABLE IF NOT EXISTS p22_stage26.admin_install_releases (
 uid text REFERENCES p22_stage26.identities(uid), content_id text, revision_id text, receipt_key text NOT NULL REFERENCES p22_stage26.receipts(key),
 PRIMARY KEY(uid,content_id,revision_id),
 FOREIGN KEY(content_id,revision_id) REFERENCES p22_stage26.admin_program_releases(content_id,revision_id)
);
CREATE TABLE IF NOT EXISTS p22_stage26.admin_program_installs (
 uid text REFERENCES p22_stage26.identities(uid), program_id text,
 first_ms bigint NOT NULL, receipt_key text NOT NULL REFERENCES p22_stage26.receipts(key),
 PRIMARY KEY(uid,program_id)
);
CREATE INDEX IF NOT EXISTS admin_installs_period ON p22_stage26.admin_program_installs(first_ms);
CREATE TABLE IF NOT EXISTS p22_stage26.admin_rating_events (
 uid text REFERENCES p22_stage26.identities(uid), event_id text, fingerprint text NOT NULL,
 content_id text NOT NULL, revision_id text NOT NULL, epoch_id text NOT NULL,
 completed_ms bigint NOT NULL, received_ms bigint NOT NULL, answers jsonb NOT NULL,
 PRIMARY KEY(uid,event_id),
 FOREIGN KEY(content_id,revision_id,epoch_id) REFERENCES p22_stage26.admin_rating_epochs(content_id,revision_id,epoch_id)
);
CREATE INDEX IF NOT EXISTS admin_rating_events_period ON p22_stage26.admin_rating_events(received_ms);
CREATE TABLE IF NOT EXISTS p22_stage26.admin_rating_votes (
 program_id text REFERENCES p22_stage26.admin_programs(program_id), epoch_id text, dimension text,
 uid text, event_id text NOT NULL, completed_ms bigint NOT NULL, value smallint NOT NULL CHECK(value BETWEEN 1 AND 5),
 PRIMARY KEY(program_id,epoch_id,dimension,uid),
 FOREIGN KEY(uid,event_id) REFERENCES p22_stage26.admin_rating_events(uid,event_id)
);
CREATE TABLE IF NOT EXISTS p22_stage26.admin_contact_events (
 event_key text PRIMARY KEY, uid text NOT NULL REFERENCES p22_stage26.identities(uid), event_id text NOT NULL,
 fingerprint text NOT NULL, kind text NOT NULL CHECK(kind IN ('OPENED','HANDOFF')), channel text,
 occurred_ms bigint NOT NULL, received_ms bigint NOT NULL,
 CHECK((kind='OPENED' AND channel IS NULL) OR (kind='HANDOFF' AND channel IS NOT NULL AND channel IN ('telegram','email'))),
 UNIQUE(uid,event_id)
);
CREATE INDEX IF NOT EXISTS admin_contact_period ON p22_stage26.admin_contact_events(kind,received_ms,event_key);
CREATE TABLE IF NOT EXISTS p22_stage26.admin_contact_ack (
 uid text REFERENCES p22_stage26.identities(uid), event_key text REFERENCES p22_stage26.admin_contact_events(event_key),
 PRIMARY KEY(uid,event_key)
);
CREATE TABLE IF NOT EXISTS p22_stage26.admin_rate (
 uid text REFERENCES p22_stage26.identities(uid), action text, window_ms bigint NOT NULL, attempts integer NOT NULL,
 PRIMARY KEY(uid,action)
);
CREATE TABLE IF NOT EXISTS p22_stage26.admin_incidents (
 incident_id text PRIMARY KEY, kind text NOT NULL, code text NOT NULL,
 opened_ms bigint NOT NULL, observed_ms bigint NOT NULL, resolved_ms bigint,
 attempts integer NOT NULL CHECK(attempts>0)
);
CREATE TABLE IF NOT EXISTS p22_stage26.admin_incident_ack (
 uid text REFERENCES p22_stage26.identities(uid), incident_id text REFERENCES p22_stage26.admin_incidents(incident_id),
 PRIMARY KEY(uid,incident_id)
);
