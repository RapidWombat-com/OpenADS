import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createTestD1 } from './helpers/d1.ts';

test('multi-project migration preserves existing grants, isolates workspaces and handles project deletion', () => {
  const { sqlite, rows } = createTestD1(13);
  sqlite.exec(`
    INSERT INTO workspace(id,name,created_at) VALUES ('w','First',1),('z','Other',1);
    INSERT INTO project(id,workspace_id,name,created_at) VALUES
      ('a','w','One',1),('b','w','Two',2),('c','z','Private',1);
    INSERT INTO report_grant(id,workspace_id,project_id,client_id,label,expires,mcp,oauth_admin)
      VALUES ('service','w','a','s','Service',100,1,NULL),('oauth','w','a','o','App',100,1,'owner');
    INSERT INTO mcp_spent_refresh VALUES ('used','oauth');
    INSERT INTO mcp_call VALUES ('req','oauth','list_projects',1,'ok');
  `);
  sqlite.exec(readFileSync(new URL('../migrations/0014_mcp_projects.sql', import.meta.url), 'utf8'));
  const scope = (id: string) =>
    rows('report_scope')
      .filter((s) => s.grant_id === id)
      .map((s) => s.project_id)
      .sort();
  assert.deepEqual(scope('service'), ['a']);
  assert.deepEqual(scope('oauth'), ['a']);
  assert.throws(() => sqlite.exec("INSERT INTO mcp_project VALUES ('w','oauth','c')"), /FOREIGN KEY/);
  assert.throws(() => sqlite.exec("UPDATE report_grant SET all_projects=1 WHERE id='service'"), /CHECK/);
  sqlite.exec("UPDATE report_grant SET all_projects=1 WHERE id='oauth'");
  assert.deepEqual(scope('oauth'), ['a', 'b']);
  sqlite.exec(`
    INSERT INTO report_grant(id,workspace_id,project_id,client_id,label,expires,mcp,oauth_admin,all_projects)
      VALUES ('past','w','a','previous','App',100,1,'owner',1);
    UPDATE report_grant SET revoked=2 WHERE id='past';
    INSERT INTO project(id,workspace_id,name,created_at) VALUES ('new','w','New',3);
  `);
  assert.deepEqual(scope('past'), ['a', 'b']);
  assert.deepEqual(scope('oauth'), ['a', 'b', 'new']);
  sqlite.exec("DELETE FROM project WHERE id IN ('new','a')");

  assert.deepEqual(scope('service'), []);
  assert.deepEqual(scope('oauth'), ['b']);
  assert.equal(rows('mcp_spent_refresh').length, 1);
  assert.equal(rows('mcp_call').length, 1);
  sqlite.exec("DELETE FROM project WHERE id='b'");
  assert.equal(rows('report_grant').length, 0);
  assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_check').all(), []);
  sqlite.close();
});
