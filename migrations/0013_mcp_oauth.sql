ALTER TABLE report_grant ADD COLUMN oauth_admin TEXT;
ALTER TABLE report_grant ADD COLUMN oauth_client TEXT;
ALTER TABLE report_grant ADD COLUMN oauth_code TEXT;
ALTER TABLE report_grant ADD COLUMN code_deadline INTEGER;
ALTER TABLE report_grant ADD COLUMN access_hash TEXT;
ALTER TABLE report_grant ADD COLUMN access_deadline INTEGER;
ALTER TABLE report_grant ADD COLUMN refresh_hash TEXT;
CREATE UNIQUE INDEX mcp_code ON report_grant(oauth_code) WHERE oauth_code IS NOT NULL;
CREATE UNIQUE INDEX mcp_access ON report_grant(access_hash) WHERE access_hash IS NOT NULL;
CREATE UNIQUE INDEX mcp_refresh ON report_grant(refresh_hash) WHERE refresh_hash IS NOT NULL;
CREATE TABLE mcp_spent_refresh (
  digest TEXT PRIMARY KEY NOT NULL,
  grant_id TEXT NOT NULL REFERENCES report_grant(id) ON DELETE CASCADE
);
CREATE INDEX mcp_spent_grant ON mcp_spent_refresh(grant_id);
CREATE TRIGGER mcp_rotate AFTER UPDATE OF refresh_hash ON report_grant
WHEN OLD.refresh_hash IS NOT NULL AND NEW.refresh_hash IS NOT NULL
BEGIN
  INSERT INTO mcp_spent_refresh VALUES (OLD.refresh_hash, OLD.id);
END;
