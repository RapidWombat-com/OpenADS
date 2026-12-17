import {
  apiError,
  json,
  methodNotAllowed,
  objectBody,
  readBody,
  rejectCrossOrigin,
  reportSession,
  session,
  type AppContext,
  type ReportContext,
} from './api.ts';
import { grantContext, importTokenKey, open, seal } from './crypto.ts';
import { deleteConnection, getConnection, listSelectedAccounts, setConnectionStatus } from './store.ts';
import { discard, isRecord, readJson, successful } from './providers/http.ts';
import { microsToMinorRounded } from './providers/detail.ts';
import type { DateWindow, CampaignRow, SourceResult } from './providers/types.ts';
import type { ReportScope } from './reporting.ts';

const provider = 'openai_ads';
class AdsError extends Error {
  readonly status: number;
  constructor(status: number) {
    super('Check the OpenAI Advertiser API key and account permissions.');
    this.status = status;
  }
}

async function get(ctx: ReportContext, token: string, query?: URLSearchParams) {
  const url = new URL('https://api.ads.openai.com/v1/ad_account' + (query ? '/insights' : ''));
  if (query) url.search = query.toString();
  const signal = AbortSignal.timeout(10000);
  const { fetcher } = ctx;
  const response = await fetcher(url.href, {
    signal,
    redirect: 'manual',
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
  });
  if (!successful(response)) {
    discard(response);
    throw new AdsError(response.status);
  }
  const data = await readJson(response, 4000000, signal);
  if (!isRecord(data)) throw new AdsError(502);
  return data;
}

export async function openAIView(ctx: AppContext, db?: D1Database, workspaceId?: string) {
  const available = Boolean(await importTokenKey(ctx.env.TOKEN_ENCRYPTION_KEY));
  const connection = db && workspaceId ? await getConnection(db, workspaceId, provider) : null;
  const account = connection && db ? (await listSelectedAccounts(db, connection.workspaceId, connection.id))[0] : null;
  return {
    available,
    connection:
      connection && account
        ? {
            name: account.name,
            currency: account.currencyCode,
            timeZone: account.timeZone,
            selectedAccounts: 1,
            status: connection.status,
          }
        : null,
  };
}

export async function changeOpenAI(request: Request, ctx: AppContext) {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  const rejected = rejectCrossOrigin(request, ctx.env);
  if (rejected) return rejected;
  const current = await session(ctx);
  if (current instanceof Response) return current;
  if (current.membership?.role !== 'admin') return apiError('Ask an admin to manage OpenAI Ads.', 403);
  const {
    db,
    membership: { workspaceId },
  } = current;
  const existing = await getConnection(db, workspaceId, provider);
  const body = objectBody(await readBody(request));
  if (body?.action === 'disconnect') {
    if (existing) await deleteConnection(db, workspaceId, existing.id);
    return json({ ok: true });
  }
  const token = body?.token;
  if (body?.action !== 'connect' || typeof token !== 'string' || !/^\S{12,4096}$/.test(token))
    return apiError('Paste the Advertiser API key from Ads Manager settings.', 400);
  const key = await importTokenKey(ctx.env.TOKEN_ENCRYPTION_KEY);
  if (!key) return apiError('Configure the workspace encryption key first.', 503);
  try {
    const { id: account, name, timezone, currency_code: currency } = await get(ctx, token);
    if (
      typeof account !== 'string' ||
      !/^adacct_[a-zA-Z0-9_-]{1,121}$/.test(account) ||
      typeof name !== 'string' ||
      !name.trim() ||
      typeof currency !== 'string' ||
      !/^[A-Z]{3}$/.test(currency) ||
      typeof timezone !== 'string' ||
      !timezone
    )
      throw new AdsError(502);
    new Intl.DateTimeFormat('en', { timeZone: timezone });
    if (existing && existing.subject !== account)
      return apiError('This key belongs to another account. Disconnect the current account before switching.', 409);
    const id = existing?.id ?? crypto.randomUUID();
    const grant = await seal(key, token, grantContext(workspaceId, id));
    const now = ctx.now();
    const write = existing
      ? db
          .prepare(
            "UPDATE connection SET provider_name=?,refresh_token_ciphertext=?,token_key_id=?,status='active',updated_at=? WHERE workspace_id=? AND id=? AND refresh_token_ciphertext=?",
          )
          .bind(name, grant.ciphertext, grant.keyId, now, workspaceId, id, existing.ciphertext)
      : db
          .prepare(
            `INSERT INTO connection(id,workspace_id,provider,provider_subject,provider_name,refresh_token_ciphertext,token_key_id,status,created_by_email,created_at,updated_at,accounts_discovered_at) VALUES (?,?,'openai_ads',?,?,?,?,'active',?,?,?,?) ON CONFLICT(workspace_id,provider) DO NOTHING`,
          )
          .bind(id, workspaceId, account, name, grant.ciphertext, grant.keyId, ctx.identity.email, now, now, now);
    const [result] = await db.batch([
      write,
      db
        .prepare(
          `INSERT INTO connected_account(id,workspace_id,connection_id,customer_id,descriptive_name,currency_code,time_zone,is_manager,account_status,login_customer_id,eligible,selected,discovered_at)
    SELECT ?,?,?,?,?,?,?,0,'ENABLED',?,1,1,? WHERE EXISTS(SELECT 1 FROM connection WHERE id=? AND workspace_id=? AND refresh_token_ciphertext=?)
    ON CONFLICT(connection_id,customer_id) DO UPDATE SET descriptive_name=excluded.descriptive_name,currency_code=excluded.currency_code,time_zone=excluded.time_zone,discovered_at=excluded.discovered_at`,
        )
        .bind(
          crypto.randomUUID(),
          workspaceId,
          id,
          account,
          name,
          currency,
          timezone,
          account,
          now,
          id,
          workspaceId,
          grant.ciphertext,
        ),
    ]);
    return result.meta.changes
      ? json({ ok: true })
      : apiError('Connection changed. Refresh Sources and try again.', 409);
  } catch (error) {
    if (error instanceof AdsError && [401, 403].includes(error.status)) return apiError(error.message, 400);
    return apiError('OpenAI Ads setup failed. Verify the ad account and retry.', 502);
  }
}

function count(v: unknown) {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw new AdsError(502);
  return v;
}

export async function openAIReport(
  ctx: ReportContext,
  window: DateWindow,
  scope: ReportScope | null,
): Promise<SourceResult> {
  const empty = { platform: 'openai', status: 'not_configured', campaigns: null } satisfies SourceResult;
  const current = await reportSession(ctx);
  if (current instanceof Response || !current.membership) return empty;
  const {
    db,
    membership: { workspaceId },
  } = current;
  const connection = await getConnection(db, workspaceId, provider);
  if (!connection) return empty;
  const account = (await listSelectedAccounts(db, workspaceId, connection.id)).find(
    (a) => !scope || scope.accountIds.has(a.id),
  );
  if (!account) return empty;
  const { currencyCode: currency, timeZone } = account;
  const key = await importTokenKey(ctx.env.TOKEN_ENCRYPTION_KEY);
  if (!key || !currency || !timeZone)
    return { platform: 'openai', status: 'unavailable', campaigns: null, detail: 'setup_required' };
  const campaigns: CampaignRow[] = [];
  const ids = new Set<string>();
  const query = new URLSearchParams({ aggregation_level: 'campaign', time_granularity: 'none', limit: '500' });
  query.set(
    'time_ranges[]',
    JSON.stringify({ type: 'date_range', since: window.start, until: window.end, timezone: timeZone }),
  );
  for (const field of ['campaign_id', 'campaign_name', 'impressions', 'clicks', 'spend_micros', 'conversions'])
    query.append('fields[]', field);
  try {
    const token = await open(key, connection, grantContext(workspaceId, connection.id));
    for (let page = 0; page < 20; page++) {
      const data = await get(ctx, token, query);
      if (!Array.isArray(data.data) || typeof data.has_more !== 'boolean') throw new AdsError(502);
      for (const row of data.data) {
        if (
          !isRecord(row) ||
          typeof row.campaign_id !== 'string' ||
          !row.campaign_id ||
          ids.has(row.campaign_id) ||
          typeof row.campaign_name !== 'string'
        )
          throw new AdsError(502);
        ids.add(row.campaign_id);
        campaigns.push({
          id: row.campaign_id,
          name: row.campaign_name,
          platform: 'openai',
          currency,
          accountId: account.customerId,
          accountName: account.name,
          connectedAccountId: account.id,
          clicks: count(row.clicks),
          impressions: count(row.impressions),
          spendMinor: microsToMinorRounded(count(row.spend_micros), currency),
          platformConversions: row.conversions == null ? null : count(row.conversions),
        });
      }
      if (!data.has_more) {
        if (connection.status !== 'active')
          await setConnectionStatus(db, workspaceId, connection.id, connection.ciphertext, 'active', ctx.now());
        return {
          platform: 'openai',
          status: 'available',
          campaigns,
          accounts: [{ id: account.customerId, name: account.name, currency, timeZone, status: 'available' }],
        };
      }
      if (typeof data.last_id !== 'string' || !data.last_id || data.last_id === query.get('after'))
        throw new AdsError(502);
      query.set('after', data.last_id);
    }
    return { platform: 'openai', status: 'unavailable', campaigns: null, detail: 'report_limit' };
  } catch (error) {
    const status = error instanceof AdsError ? error.status : 0;
    if ((status === 401 || status === 403) && connection.status === 'active')
      await setConnectionStatus(db, workspaceId, connection.id, connection.ciphertext, 'error', ctx.now());
    return {
      platform: 'openai',
      status: 'unavailable',
      campaigns: null,
      ...(status === 401 || status === 403
        ? { detail: 'reconnect_required' }
        : status === 429
          ? { detail: 'rate_limited' }
          : {}),
    };
  }
}
