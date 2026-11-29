-- Additive migration. Existing installations without a security row have generation 0.
CREATE TABLE IF NOT EXISTS p22_stage26.installation_security (
 iid text PRIMARY KEY REFERENCES p22_stage26.installations(iid),
 blocked boolean NOT NULL,
 generation bigint NOT NULL CHECK (generation > 0)
);

ALTER TABLE p22_stage26.sessions
 ADD COLUMN IF NOT EXISTS installation_generation bigint NOT NULL DEFAULT 0
 CHECK (installation_generation >= 0);
