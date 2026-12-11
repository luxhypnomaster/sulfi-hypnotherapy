-- Caller owns the transaction; never run outside an isolated controlled migration/restore.
-- Isolated candidate: 012 requires IAM 009/010. Temporary authentication state.
CREATE TABLE IF NOT EXISTS p22_stage26.iam_stepup_challenges (
 challenge_id text PRIMARY KEY CHECK(challenge_id ~ '^[A-Za-z0-9_-]{43}$'),
 sid text NOT NULL REFERENCES p22_stage26.iam_access_bindings(sid),
 action_hash text NOT NULL CHECK(action_hash ~ '^[0-9a-f]{64}$'),
 nonce text NOT NULL CHECK(nonce ~ '^[A-Za-z0-9_-]{43}$'),
 environment text NOT NULL,
 audience text NOT NULL,
 created_at bigint NOT NULL CHECK(created_at>=0),
 expires_at bigint NOT NULL CHECK(expires_at>created_at AND expires_at-created_at<=180),
 consumed_at bigint CHECK(consumed_at>=created_at AND consumed_at<expires_at),
 UNIQUE(sid)
);
CREATE INDEX IF NOT EXISTS iam_stepup_challenges_expiry ON p22_stage26.iam_stepup_challenges(expires_at);
-- Only pseudonymous HMAC buckets from trusted transport metadata.
-- All rows are transient; no raw network identifiers or credentials.
CREATE TABLE IF NOT EXISTS p22_stage26.iam_rate_windows (
 action text NOT NULL CHECK(action IN ('ENROLL_ISSUE','ENROLL_COMPLETE','RESUME_ISSUE','RESUME_COMPLETE','STEPUP_ISSUE','STEPUP_COMPLETE')),
 bucket_hash text NOT NULL CHECK(bucket_hash ~ '^[0-9a-f]{64}$'),
 window_start bigint NOT NULL CHECK(window_start>=0),
 attempts integer NOT NULL CHECK(attempts>0),
 PRIMARY KEY(action,bucket_hash)
);
CREATE INDEX IF NOT EXISTS iam_rate_windows_age ON p22_stage26.iam_rate_windows(window_start);
