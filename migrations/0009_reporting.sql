CREATE TABLE report_grant (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  client_id TEXT UNIQUE NOT NULL,
  label TEXT NOT NULL,
  expires INTEGER NOT NULL,
  revoked INTEGER,
  last_request INTEGER,
  last_complete INTEGER,
  outcome TEXT,
  request_id TEXT,
  bucket INTEGER NOT NULL DEFAULT 0,
  hits INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY(workspace_id, project_id) REFERENCES project(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX report_project ON report_grant(workspace_id,project_id);
