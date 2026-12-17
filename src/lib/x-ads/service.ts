import {
  ADMIN_ONLY, apiError, iso, json, objectBody, readBody, rejectCrossOrigin, session, reportSession, type ReportContext, type AppContext,
} from '../api.ts';
import { grantContext, importTokenKey, open, seal } from '../crypto.ts';
import type { DateWindow, SourceDetail, SourceResult } from '../providers/types.ts';
import type { ReportScope } from '../reporting.ts';
import { deleteConnection, getConnection, listAccounts, listSelectedAccounts, type ConnectionRow } from '../store.ts';
import type { XCredentials } from './oauth.ts';
import {
  discoverXAccounts, isXId, xActiveCampaigns, xClient, XAdsError, xPlanCampaigns, xReportCost, xReportPlan,
  type XReportPlan,
} from './provider.ts';
import type { AccountRow } from '../store.ts';
import type { CampaignRow } from '../providers/types.ts';
import { saveXDiscovery, selectXAccounts } from './store.ts';

const PROVIDER = 'x_ads';
const MAX_SELECTED = 25;
/**
 * X requests per report at most (discovery uses 10). In /api/campaigns.json X runs
 * after Google and Meta and gets the smaller of this and what they left of the
 * report's fetch budget (REPORT_FETCH_LIMIT).
 */
const MAX_REPORT_REQUESTS = 40;
const CREDENTIAL_FIELDS = ['consumerKey', 'consumerSecret', 'accessToken', 'accessTokenSecret'] as const;

function parseCredentials(value: unknown): XCredentials | null {
  const body = objectBody(value);
  if (!body || Object.keys(body).length !== CREDENTIAL_FIELDS.length) return null;
  const [consumerKey, consumerSecret, accessToken, accessTokenSecret] = CREDENTIAL_FIELDS.map(field => body[field]);
  const credential = (token: unknown): token is string => typeof token === 'string' && /^[\x21-\x7e]{1,512}$/.test(token);
  return credential(consumerKey) && credential(consumerSecret) && credential(accessToken) && credential(accessTokenSecret)
    ? { consumerKey, consumerSecret, accessToken, accessTokenSecret } : null;
}

async function savedCredentials(key: NonNullable<Awaited<ReturnType<typeof importTokenKey>>>, connection: ConnectionRow) {
  try {
    return parseCredentials(JSON.parse(await open(key, connection, grantContext(connection.workspaceId, connection.id))));
  } catch {
    return null;
  }
}

export async function xSourcesView(ctx: AppContext, db?: D1Database, workspaceId?: string, includeAccounts = false) {
  const available = Boolean(await importTokenKey(ctx.env.TOKEN_ENCRYPTION_KEY));
  const connection = db && workspaceId ? await getConnection(db, workspaceId, PROVIDER) : null;
  const rows = db && connection ? await listAccounts(db, connection.workspaceId, connection.id) : [];
  return {
    available,
    connection: connection ? {
      accountsDiscoveredAt: iso(connection.accountsDiscoveredAt),
      eligibleAccounts: rows.filter(row => row.eligible && row.staleSince === null).length,
      selectedAccounts: rows.filter(row => row.selected).length,
    } : null,
    accounts: (includeAccounts ? rows : []).map(row => ({
      id: row.customerId, name: row.name, timeZone: row.timeZone, eligible: row.eligible && row.staleSince === null,
      selected: row.selected, stale: row.staleSince !== null,
    })),
    maxSelected: MAX_SELECTED,
  };
}

export async function xAccountsResponse(ctx: AppContext) {
  const current = await session(ctx);
  if (current instanceof Response) return current;
  return json({
    role: current.membership?.role ?? null,
    ...await xSourcesView(ctx, current.db, current.membership?.workspaceId, true),
  });
}

/** All credential, discovery and selection changes pass the same POST guard. */
export async function changeXSource(request: Request, ctx: AppContext, action: 'setup' | 'discover' | 'accounts' | 'disconnect') {
  const rejected = rejectCrossOrigin(request, ctx.env);
  if (rejected) return rejected;
  try {
    const current = await session(ctx);
    if (current instanceof Response) return current;
    if (current.membership?.role !== 'admin') return apiError(ADMIN_ONLY, 403);
    const { db, membership: { workspaceId } } = current;
    const connection = await getConnection(db, workspaceId, PROVIDER);
    const view = async () => json({ role: 'admin', ...await xSourcesView(ctx, db, workspaceId, true) });
    if (action === 'disconnect') {
      if (connection) await deleteConnection(db, workspaceId, connection.id);
      return view();
    }
    if (action === 'accounts') {
      const body = objectBody(await readBody(request));
      const ids = body?.accountIds;
      if (!body || Object.keys(body).length !== 1 || !Array.isArray(ids) || ids.length > MAX_SELECTED
        || !ids.every(isXId) || ids.length !== new Set(ids).size) return apiError('Invalid X Ads account selection.', 400);
      if (!connection || !await selectXAccounts(db, connection, ids)) {
        return apiError('Choose accounts from the current X Ads account list and try again.', 409);
      }
      return view();
    }
    const key = await importTokenKey(ctx.env.TOKEN_ENCRYPTION_KEY);
    if (!key) return apiError('X Ads needs the workspace encryption key.', 503);
    const credentials = action === 'setup' ? parseCredentials(await readBody(request, 4_096))
      : connection ? await savedCredentials(key, connection) : null;
    if (!credentials) return action === 'setup' ? apiError('Enter all four OAuth 1.0a credentials.', 400)
      : apiError('Save X Ads credentials before refreshing accounts.', 409);
    const found = await discoverXAccounts(xClient(credentials, ctx.fetcher, 10, ctx.now).get);
    // A replacement must still be able to see every selected account. Use refresh
    // with the old grant to make changes to selections before rotating ownership.
    const id = connection?.id ?? crypto.randomUUID();
    if (action === 'setup' && connection) {
      const selected = await listSelectedAccounts(db, workspaceId, id);
      const accessible = new Set(found.filter(item => item.eligible).map(item => item.id));
      if (selected.some(item => !accessible.has(item.customerId))) {
        return apiError('The replacement credentials must have access to all selected X Ads accounts.', 409);
      }
    }
    const grant = await seal(key, JSON.stringify(credentials), grantContext(workspaceId, id));
    const accounts = found.map(item => ({
      customerId: item.id, name: item.name, timeZone: item.timeZone, eligible: item.eligible,
      status: item.eligible ? 'ENABLED' as const : 'UNKNOWN' as const, currencyCode: null,
      loginCustomerId: item.id, managerCustomerId: null, manager: false,
    }));
    if (!await saveXDiscovery(db, { id, workspaceId }, connection, grant, accounts, ctx.identity.email, ctx.now(), action === 'setup')) {
      return apiError('X Ads changed during discovery. Reload Sources and try again.', 409);
    }
    return view();
  } catch (error) {
    if (error instanceof XAdsError) {
      if (error.kind === 'auth') return apiError('X rejected access. Check Standard Access, regenerated tokens and ad account permissions.', 409);
      if (error.kind === 'rate_limit') return apiError('X Ads rate limit reached. Try again after the rate limit resets.', 429);
      if (error.kind === 'report_limit') return apiError('X Ads discovery exceeded the supported page limit.', 502);
    }
    return apiError('X Ads did not return a complete account list. Try again later.', 502);
  }
}

export async function xReportSource(
  ctx: ReportContext, window: DateWindow, scope: ReportScope | null, maxRequests = MAX_REPORT_REQUESTS,
): Promise<SourceResult> {
  const unavailable = (detail?: SourceDetail): SourceResult => ({
    platform: 'x', status: 'unavailable', campaigns: null, ...(detail ? { detail } : {}),
  });
  const notConfigured = (detail?: SourceDetail): SourceResult => ({
    platform: 'x', status: 'not_configured', campaigns: null, ...(detail ? { detail } : {}),
  });
  const current = await reportSession(ctx);
  if (current instanceof Response || !current.membership) return notConfigured();
  const { db, membership: { workspaceId } } = current;
  const connection = await getConnection(db, workspaceId, PROVIDER);
  if (!connection) return notConfigured();
  const selected = (await listSelectedAccounts(db, workspaceId, connection.id))
    .filter(account => !scope || scope.accountIds.has(account.id));
  if (!selected.length) return notConfigured('no_accounts_selected');
  const key = await importTokenKey(ctx.env.TOKEN_ENCRYPTION_KEY);
  if (!key) return unavailable('setup_required');
  const credentials = await savedCredentials(key, connection);
  if (!credentials) return unavailable('reconnect_required');
  // The planned-cost checks below turn a report that does not fit into report_limit before stats.
  const client = xClient(credentials, ctx.fetcher, Math.max(0, Math.min(MAX_REPORT_REQUESTS, maxRequests)), ctx.now);
  const now = ctx.now();
  interface Outcome { account: AccountRow; plan?: XReportPlan; rows?: CampaignRow[]; error?: unknown; currency: string | null }
  const outcomes: Outcome[] = selected.map(account => {
    try {
      return { account, plan: xReportPlan(account, window, now), currency: null };
    } catch (error) {
      return { account, error, currency: null };
    }
  });
  const pending = () => outcomes.filter((item): item is Outcome & { plan: XReportPlan } => Boolean(item.plan) && !item.error);
  // Check the whole report's request count before each fan-out phase, so a report
  // that cannot finish fails before it spends X requests on stats.
  const reserve = (needed: number) => {
    try {
      client.checkBudget(needed);
    } catch (error) {
      for (const item of pending()) item.error = error;
    }
  };
  reserve(pending().reduce((sum, item) => sum + item.plan.lookups.length, 0));
  for (const item of pending()) {
    try {
      await xActiveCampaigns(client, item.plan);
    } catch (error) {
      item.error = error;
    }
  }
  reserve(pending().reduce((sum, item) => sum + xReportCost(item.plan), 0));
  for (const item of pending()) {
    try {
      const rows = await xPlanCampaigns(client, item.plan);
      const currencies = new Set(rows.map(row => row.currency));
      Object.assign(item, { rows, currency: currencies.size === 1 ? rows[0]!.currency : null });
    } catch (error) {
      item.error = error;
    }
  }
  const accounts = outcomes.map(({ account, currency, rows }) => ({
    id: account.customerId, name: account.name, timeZone: account.timeZone, currency,
    status: rows ? 'available' as const : 'unavailable' as const,
  }));
  const failure = outcomes.find(result => !result.rows);
  if (failure) {
    const error = failure.error;
    const kind = error instanceof XAdsError ? error.kind : null;
    return {
      // A timeout is reported as the request limit: a smaller report is the actionable fix.
      ...unavailable(kind === 'auth' ? 'reconnect_required' : kind === 'rate_limit' ? 'rate_limited'
        : kind === 'report_limit' || kind === 'timeout' ? 'report_limit' : kind === 'timezone' ? 'timezone_unsupported'
          : kind === 'stale_account' ? 'account_access_changed' : undefined),
      accounts,
    };
  }
  return { platform: 'x', status: 'available', campaigns: outcomes.flatMap(result => result.rows ?? []), accounts };
}
