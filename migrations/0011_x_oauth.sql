CREATE TABLE x_oauth_intent (
  state_hash TEXT PRIMARY KEY,
  challenge TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  email TEXT NOT NULL,
  revision TEXT NOT NULL,
  client_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;

ALTER TABLE connection ADD COLUMN x_refresh_until INTEGER NOT NULL DEFAULT 0;
