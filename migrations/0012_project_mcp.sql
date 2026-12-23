ALTER TABLE report_grant ADD COLUMN mcp INTEGER NOT NULL DEFAULT 0 CHECK(mcp IN (0,1));
ALTER TABLE report_grant ADD COLUMN x_owner TEXT CHECK(x_owner IS NULL OR mcp = 1);
CREATE TABLE mcp_call (
  request_id TEXT PRIMARY KEY NOT NULL,
  grant_id TEXT NOT NULL REFERENCES report_grant(id) ON DELETE CASCADE,
  tool TEXT NOT NULL,
  started INTEGER NOT NULL,
  outcome TEXT NOT NULL
);
CREATE INDEX mcp_call_history ON mcp_call(grant_id, started DESC);
