ALTER TABLE report_grant ADD COLUMN all_projects INTEGER NOT NULL DEFAULT 0
  CHECK (all_projects IN (0,1) AND (all_projects=0 OR oauth_admin IS NOT NULL));

CREATE UNIQUE INDEX report_workspace_grant ON report_grant(workspace_id,id);

CREATE TABLE mcp_project (
  workspace_id TEXT NOT NULL,
  grant_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  PRIMARY KEY (grant_id,project_id),
  FOREIGN KEY (workspace_id,grant_id) REFERENCES report_grant(workspace_id,id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id,project_id) REFERENCES project(workspace_id,id) ON DELETE CASCADE
);

CREATE INDEX mcp_by_project ON mcp_project(workspace_id,project_id);

CREATE VIEW report_scope AS
  SELECT workspace_id,id AS grant_id,project_id FROM report_grant
  UNION
  SELECT g.workspace_id,g.id,p.id FROM report_grant g
    JOIN project p ON p.workspace_id=g.workspace_id
    WHERE g.all_projects=1 AND g.oauth_admin IS NOT NULL
  UNION
  SELECT g.workspace_id,g.id,m.project_id FROM report_grant g
    JOIN mcp_project m ON m.grant_id=g.id AND m.workspace_id=g.workspace_id
    WHERE g.oauth_admin IS NOT NULL;

CREATE TRIGGER mcp_keep_remaining BEFORE DELETE ON project
BEGIN
  UPDATE report_grant SET project_id=COALESCE(
    (SELECT s.project_id FROM report_scope s
     WHERE s.grant_id=report_grant.id AND s.project_id<>OLD.id ORDER BY s.project_id LIMIT 1),
    project_id)
  WHERE workspace_id=OLD.workspace_id AND project_id=OLD.id AND oauth_admin IS NOT NULL;
END;

CREATE TRIGGER mcp_freeze_revoked AFTER UPDATE OF revoked ON report_grant
WHEN OLD.revoked IS NULL AND NEW.revoked IS NOT NULL AND NEW.all_projects=1
BEGIN
  INSERT OR IGNORE INTO mcp_project(workspace_id,grant_id,project_id)
    SELECT workspace_id,NEW.id,id FROM project WHERE workspace_id=NEW.workspace_id AND id<>NEW.project_id;
  UPDATE report_grant SET all_projects=0 WHERE id=NEW.id;
END;
