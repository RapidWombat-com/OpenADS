import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createTestD1 } from './helpers/d1.ts';

test('0008–0010 preserve Google, Meta and X accounts, project assignments, pending reconnects and reporting grants', () => {
  const { sqlite, rows } = createTestD1(7);
  sqlite.exec(`
    INSERT INTO workspace (id, name, is_default, created_at) VALUES ('a','Default',1,10),('b','Other',0,10);
    INSERT INTO membership VALUES ('a','fixture@example.test','admin',10,11);
    INSERT INTO google_setup (id, project_id, updated_at) VALUES (1,'fixture-project',10);
    INSERT INTO meta_setup (id, app_id, updated_at) VALUES (1,'12345',10);
    INSERT INTO instance_meta VALUES ('token_key_id','fixture-key',10);
    INSERT INTO oauth_state VALUES ('hash','a','fixture@example.test','google_ads',NULL,10,20);
    INSERT INTO connection (id,workspace_id,provider,provider_subject,provider_email,provider_name,
      refresh_token_ciphertext,token_key_id,token_expires_at,status,created_by_email,accounts_discovered_at,created_at,updated_at)
    VALUES ('g','a','google_ads','google-owner','fixture@example.test',NULL,'cipher-g','fixture-key',NULL,'active','fixture@example.test',11,10,11),
      ('m','a','meta_ads','meta-owner',NULL,'Meta Name','cipher-m','fixture-key',20,'expired','fixture@example.test',11,10,11);
    INSERT INTO connected_account (id,workspace_id,connection_id,customer_id,descriptive_name,currency_code,
      time_zone,is_manager,account_status,login_customer_id,manager_customer_id,business_id,business_name,
      eligible,selected,discovered_at,stale_since)
    VALUES ('ag','a','g','123','Google Name','EUR','Europe/Lisbon',0,'ENABLED','456','456',NULL,NULL,1,1,11,12),
      ('am','a','m','789','Meta Name','GBP','Europe/London',0,'ENABLED','789',NULL,'12345','Business',1,1,11,NULL);
    INSERT INTO project VALUES ('pa','a','Owned Project',10),('pb','b','Other Project',10);
    INSERT INTO project_account VALUES ('ag','a','pa',10),('am','a','pa',10);
    INSERT INTO pending_connection (id,workspace_id,provider,replaces_connection_id,replaces_subject,provider_subject,
      token_ciphertext,token_key_id,discovery,created_by_email,created_at,expires_at)
    VALUES ('pg','a','google_ads','g','google-owner','next-google','pending-g','fixture-key','{}','fixture@example.test',12,20),
      ('pm','a','meta_ads','m','meta-owner','next-meta','pending-m','fixture-key','{}','fixture@example.test',12,20);
  `);
  const tables = ['workspace', 'membership', 'google_setup', 'meta_setup', 'instance_meta', 'oauth_state',
    'connection', 'connected_account', 'project', 'project_account', 'pending_connection'];
  const snapshot = () => tables.map(table => rows(table).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))));
  const before = snapshot();

  // D1 applies migrations inside a transaction. Foreign keys remain enabled.
  sqlite.exec('BEGIN');
  sqlite.exec(readFileSync(new URL('../migrations/0008_x_ads.sql', import.meta.url), 'utf8'));
  sqlite.exec('COMMIT');
  assert.deepEqual(snapshot(), before);
  assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_check').all(), []);
  assert.throws(() => sqlite.exec("INSERT INTO project_account VALUES ('ag','b','pb',10)"), /constraint/i);
  assert.throws(() => sqlite.exec("UPDATE connected_account SET customer_id = 'x123' WHERE id = 'ag'"), /numeric/);
  sqlite.exec(`
    INSERT INTO connection (id,workspace_id,provider,provider_subject,refresh_token_ciphertext,token_key_id,
      status,created_by_email,created_at,updated_at)
    VALUES ('x','a','x_ads','owner-grant','cipher-x','fixture-key','active','fixture@example.test',10,10);
    INSERT INTO connected_account (id,workspace_id,connection_id,customer_id,is_manager,account_status,
      login_customer_id,eligible,selected,discovered_at)
    VALUES ('ax','a','x','x123',0,'ENABLED','x123',1,1,10);
  `);
  assert.throws(() => sqlite.exec("INSERT INTO project_account VALUES ('ax','b','pb',10)"), /foreign key/i);
  sqlite.exec("INSERT INTO project_account VALUES ('ax','a','pa',10)");
  const previousRelease = snapshot();
  sqlite.exec('BEGIN');
  sqlite.exec(readFileSync(new URL('../migrations/0009_reporting.sql', import.meta.url), 'utf8'));
  sqlite.exec('COMMIT');
  assert.deepEqual(snapshot(), previousRelease);
  assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_check').all(), []);
  sqlite.exec("INSERT INTO report_grant(id,workspace_id,project_id,client_id,label,expires) VALUES('grant','a','pa','client','Reports',1000)");
  tables.push('report_grant');
  const withX = snapshot();
  sqlite.exec('BEGIN');
  sqlite.exec(readFileSync(new URL('../migrations/0010_openai.sql', import.meta.url), 'utf8'));
  sqlite.exec('COMMIT');
  assert.deepEqual(snapshot(), withX);
  assert.deepEqual(snapshot().slice(0, previousRelease.length), previousRelease);
  assert.equal(sqlite.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok');
  assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_check').all(), []);
  assert.throws(() => sqlite.exec("UPDATE connected_account SET customer_id='adacct_test' WHERE id='ax'"), /Invalid X/);
  sqlite.exec("DELETE FROM connection WHERE id = 'g'");
  assert.deepEqual(rows('project_account').map(row => row.connected_account_id).sort(), ['am', 'ax']);
  assert.deepEqual(rows('pending_connection').map(row => row.id), ['pm']);
  assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_check').all(), []);
});

test('0012 keeps pre-existing report grants outside MCP', () => {
  const { sqlite, rows } = createTestD1(11);
  sqlite.exec(`
    INSERT INTO workspace VALUES ('w','Demo',1,10);
    INSERT INTO project VALUES ('p','w','Demo',10);
    INSERT INTO report_grant(id,workspace_id,project_id,client_id,label,expires)
      VALUES('legacy','w','p','client','Reports',1000);
  `);
  sqlite.exec(readFileSync(new URL('../migrations/0012_project_mcp.sql', import.meta.url), 'utf8'));
  assert.equal(rows('report_grant')[0]?.mcp, 0);
  assert.equal(rows('report_grant')[0]?.x_owner, null);
  assert.throws(() => sqlite.exec("UPDATE report_grant SET x_owner='admin@example.test'"), /constraint/i);
  assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_check').all(), []);
});
