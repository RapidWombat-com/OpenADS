import type { Sealed } from '../crypto.ts';
import type { ConnectionRow, DiscoveredAccount } from '../store.ts';

export interface XConnectionKey { id: string; workspaceId: string }

/**
 * Store only a complete discovery. The fresh ciphertext doubles as a revision:
 * if a concurrent refresh, reconnect or disconnect wins, these writes do nothing.
 * Selections are preserved from the rows as they exist inside the batch.
 */
export async function saveXDiscovery(
  db: D1Database, key: XConnectionKey, previous: ConnectionRow | null, grant: Sealed,
  accounts: readonly DiscoveredAccount[], email: string, now: number, requireSelected: boolean,
): Promise<boolean> {
  const { id, workspaceId } = key;
  const catalog = JSON.stringify(accounts.map(account => ({
    id: crypto.randomUUID(), customerId: account.customerId, name: account.name, timeZone: account.timeZone,
    eligible: Number(account.eligible), status: account.status,
  })));
  const update = previous
    ? db.prepare(`UPDATE connection SET refresh_token_ciphertext = ?, token_key_id = ?, status = 'active',
        accounts_discovered_at = ?, updated_at = ?
        WHERE id = ? AND workspace_id = ? AND provider = 'x_ads' AND refresh_token_ciphertext = ? AND x_refresh_until <= ?
          AND (? = 0 OR NOT EXISTS (SELECT 1 FROM connected_account selected
            WHERE selected.workspace_id = connection.workspace_id AND selected.connection_id = connection.id
              AND selected.selected = 1 AND NOT EXISTS (SELECT 1 FROM json_each(?) found
                WHERE json_extract(found.value, '$.customerId') = selected.customer_id
                  AND json_extract(found.value, '$.eligible') = 1)))`)
      .bind(grant.ciphertext, grant.keyId, now, now, id, workspaceId, previous.ciphertext, now, Number(requireSelected), catalog)
    : db.prepare(`INSERT INTO connection (id, workspace_id, provider, provider_subject, refresh_token_ciphertext,
        token_key_id, status, created_by_email, accounts_discovered_at, created_at, updated_at)
        VALUES (?, ?, 'x_ads', 'owner-grant', ?, ?, 'active', ?, ?, ?, ?)
        ON CONFLICT (workspace_id, provider) DO NOTHING`)
      .bind(id, workspaceId, grant.ciphertext, grant.keyId, email, now, now, now);
  const current = `EXISTS (SELECT 1 FROM connection WHERE workspace_id = ? AND id = ?
    AND provider = 'x_ads' AND refresh_token_ciphertext = ?)`;
  const keep = `(selected = 1 OR EXISTS (SELECT 1 FROM project_account
    WHERE workspace_id = connected_account.workspace_id AND connected_account_id = connected_account.id))`;
  const missing = `NOT EXISTS (SELECT 1 FROM json_each(?) found
    WHERE json_extract(found.value, '$.customerId') = connected_account.customer_id)`;
  const [result] = await db.batch([
    update,
    db.prepare(`DELETE FROM connected_account WHERE workspace_id = ? AND connection_id = ?
      AND NOT ${keep} AND ${missing} AND ${current}`)
      .bind(workspaceId, id, catalog, workspaceId, id, grant.ciphertext),
    db.prepare(`UPDATE connected_account SET stale_since = coalesce(stale_since, ?)
      WHERE workspace_id = ? AND connection_id = ? AND ${missing} AND ${current}`)
      .bind(now, workspaceId, id, catalog, workspaceId, id, grant.ciphertext),
    db.prepare(`INSERT INTO connected_account (id, workspace_id, connection_id, customer_id, descriptive_name,
        time_zone, is_manager, account_status, login_customer_id, eligible, selected, discovered_at)
      SELECT json_extract(value, '$.id'), ?, ?, json_extract(value, '$.customerId'), json_extract(value, '$.name'),
        json_extract(value, '$.timeZone'), 0, json_extract(value, '$.status'), json_extract(value, '$.customerId'),
        json_extract(value, '$.eligible'), 0, ?
      FROM json_each(?) WHERE ${current}
      ON CONFLICT (connection_id, customer_id) DO UPDATE SET descriptive_name = excluded.descriptive_name,
        time_zone = excluded.time_zone, account_status = excluded.account_status,
        eligible = max(connected_account.selected, excluded.eligible), discovered_at = excluded.discovered_at,
        stale_since = CASE WHEN excluded.eligible = 0 AND connected_account.selected = 1
          THEN coalesce(connected_account.stale_since, excluded.discovered_at) ELSE NULL END`)
      .bind(workspaceId, id, now, catalog, workspaceId, id, grant.ciphertext),
  ]);
  return (result?.meta.changes ?? 0) > 0;
}

export async function selectXAccounts(
  db: D1Database, connection: ConnectionRow, ids: readonly string[],
): Promise<boolean> {
  const requested = JSON.stringify(ids);
  const result = await db.prepare(`UPDATE connected_account
    SET selected = (customer_id IN (SELECT value FROM json_each(?)))
    WHERE workspace_id = ? AND connection_id = ?
      AND EXISTS (SELECT 1 FROM connection WHERE workspace_id = ? AND id = ? AND refresh_token_ciphertext = ?)
      AND (SELECT count(*) FROM connected_account AS allowed
        WHERE allowed.workspace_id = ? AND allowed.connection_id = ? AND allowed.eligible = 1
          AND (allowed.stale_since IS NULL OR allowed.selected = 1)
          AND allowed.customer_id IN (SELECT value FROM json_each(?))) = ?
      AND selected <> (customer_id IN (SELECT value FROM json_each(?)))`)
    .bind(requested, connection.workspaceId, connection.id, connection.workspaceId, connection.id, connection.ciphertext,
      connection.workspaceId, connection.id, requested, ids.length, requested).run();
  if ((result.meta.changes ?? 0) > 0) return true;
  // An unchanged, valid selection is idempotent. A stale connection or unknown account is a conflict.
  const match = await db.prepare(`SELECT EXISTS (SELECT 1 FROM connection
    WHERE workspace_id = ? AND id = ? AND refresh_token_ciphertext = ?)
    AND (SELECT count(*) FROM connected_account WHERE workspace_id = ? AND connection_id = ? AND selected = 1) = ?
    AND NOT EXISTS (SELECT 1 FROM connected_account WHERE workspace_id = ? AND connection_id = ?
      AND selected = 1 AND customer_id NOT IN (SELECT value FROM json_each(?))) AS same`)
    .bind(connection.workspaceId, connection.id, connection.ciphertext, connection.workspaceId, connection.id,
      ids.length, connection.workspaceId, connection.id, requested).first<number>('same');
  return match === 1;
}
