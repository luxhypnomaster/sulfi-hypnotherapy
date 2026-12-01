-- Explicit staging migration. Ciphertext only. Never run on the device or in GAS6.
CREATE TABLE IF NOT EXISTS p22_stage26.drive_oauth_vault (
 client_id text NOT NULL,
 folder_id text NOT NULL,
 owner_permission_id text NOT NULL,
 encrypted_refresh_token text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(client_id, folder_id)
);
