-- DIRECT schema V2. Additive; the existing V1 runtime does not use this table.
-- Caller owns the existing migration transaction and advisory lock.
CREATE TABLE p22_stage26.schema_migrations (
 version integer PRIMARY KEY,
 file text NOT NULL,
 sha256 text NOT NULL,
 baseline_fingerprint text NOT NULL,
 previous_fingerprint text NOT NULL,
 fingerprint text NOT NULL
);
