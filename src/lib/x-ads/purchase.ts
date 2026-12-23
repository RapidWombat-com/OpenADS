import { isAllowedEmail, parseAllowlist } from '../access.ts';
import { objectBody } from '../api.ts';
import { adminEmails, type AppConfig } from '../config.ts';
import { importTokenKey } from '../crypto.ts';
import { discard, readJson, successful } from '../providers/http.ts';
import { getConnection } from '../store.ts';
import { loadGrant } from './grant.ts';
import { isXId } from './provider.ts';

type PurchaseConfig = AppConfig & Partial<Record<
  'X_CAPI_MODE' | 'X_CAPI_PROJECT' | 'X_CAPI_ACCOUNT' | 'X_CAPI_PIXEL' | 'X_CAPI_EVENT' | 'X_CAPI_OWNER' | 'ACCESS_ALLOWED_EMAILS', string>>;

export async function sendPurchase(env: PurchaseConfig, input: unknown, fetcher: typeof fetch, now: () => number) {
  const { DB: db, X_CAPI_PROJECT: projectId, X_CAPI_ACCOUNT: account, X_CAPI_PIXEL: pixel,
    X_CAPI_EVENT: event, X_CAPI_OWNER: owner } = env;
  const payment = objectBody(input);
  const allowed = parseAllowlist(env.ACCESS_ALLOWED_EMAILS);
  if (env.X_CAPI_MODE !== 'send' || !db || !owner || !allowed || !isAllowedEmail(owner, allowed) || !adminEmails(env)?.has(owner) || !projectId || !isXId(account)
    || !isXId(pixel) || !isXId(event) || !payment || payment.project !== projectId
    || payment.account !== account || payment.pixel !== pixel || payment.event !== event) return false;
  const { checkout, emailHash, cents, paidAt } = payment;
  const seconds = Math.floor(now() / 1000);
  if (typeof checkout !== 'string' || !/^cs_live_[a-zA-Z0-9]{1,240}$/.test(checkout)
    || typeof emailHash !== 'string' || !/^[a-f0-9]{64}$/.test(emailHash)
    || typeof cents !== 'number' || !Number.isSafeInteger(cents) || cents <= 0
    || typeof paidAt !== 'number' || !Number.isSafeInteger(paidAt)
    || paidAt > seconds || seconds - paidAt > 167 * 3600) return false;

  const assignment = db.prepare(`SELECT a.workspace_id FROM connected_account a
    JOIN project_account p ON p.workspace_id=a.workspace_id AND p.connected_account_id=a.id
    JOIN connection c ON c.workspace_id=a.workspace_id AND c.id=a.connection_id
    WHERE p.project_id=? AND c.provider='x_ads' AND c.status='active'
      AND a.customer_id=? AND a.eligible=1 AND a.selected=1 AND a.stale_since IS NULL`).bind(projectId, account);
  const assigned = await assignment.first<{ workspace_id: string }>();
  const workspaceId = assigned?.workspace_id;
  const key = await importTokenKey(env.TOKEN_ENCRYPTION_KEY);
  if (!workspaceId || !key) return false;
  const connection = await getConnection(db, workspaceId, 'x_ads');
  if (!connection || connection.status !== 'active') return false;
  const current = await loadGrant({ env, db, workspaceId, projectId, fetcher, now }, db, key, connection);
  if (!current || !('version' in current.grant) || current.grant.owner !== owner
    || !await assignment.first()) return false;

  const signal = AbortSignal.timeout(10000);
  const response = await fetcher('https://ads-api.x.com/12/measurement/conversions/' + pixel, {
    method: 'POST', redirect: 'manual', signal,
    headers: { Authorization: 'Bearer ' + current.grant.accessToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ conversions: [{ event_id: event, conversion_id: checkout,
      conversion_time: new Date(paidAt * 1000).toISOString(), value: (cents / 100).toFixed(2),
      price_currency: 'USD', identifiers: [{ hashed_email: emailHash }] }] }),
  });
  if (!successful(response)) {
    discard(response);
    return false;
  }
  const result = objectBody(await readJson(response, 16384, signal));
  return objectBody(result?.data)?.conversions_processed === 1 && !result?.error
    && (result?.errors === undefined || (Array.isArray(result.errors) && result.errors.length === 0));
}
