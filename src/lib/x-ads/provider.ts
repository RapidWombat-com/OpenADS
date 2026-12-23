import { discard, isRecord, readJson, REDIRECT_MODE, successful } from '../providers/http.ts';
import { X_PLACEMENT, type CampaignRow, type CampaignStatus, type DateWindow, type Fetcher } from '../providers/types.ts';
import type { AccountRow } from '../store.ts';
import { signXRequest, type XCredentials } from './oauth.ts';

const ORIGIN = 'https://ads-api.x.com';
const VERSION = '/12';
const PAGE_SIZE = 100;
const MAX_PAGES = 10;
const MAX_STATS_IDS = 20;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MAX_STATS_RANGE = 7 * DAY;
/** X documents a 90-day maximum span per Active Entities request. */
const MAX_LOOKUP_RANGE = 90 * DAY;
/** X processes billing adjustments for up to 14 days after the event. */
const SETTLEMENT = 14 * DAY;
const MAX_ACTIVE_ROWS = 10_000;
/** campaign_ids accepts up to 200 IDs; ask for a larger page so one page holds a batch. */
const MAX_METADATA_IDS = 100;
const METADATA_PAGE_SIZE = 200;
const STATS_CONCURRENCY = 4;
const TIMEOUT_MS = 20_000;
export const isXId = (value: unknown): value is string => typeof value === 'string' && /^[a-z0-9]{1,20}$/.test(value);

type XFailure = 'auth' | 'rate_limit' | 'unavailable' | 'report_limit' | 'timezone' | 'stale_account' | 'timeout';
export class XAdsError extends Error {
  readonly kind: XFailure;
  constructor(kind: XFailure = 'unavailable') {
    super('X Ads request failed.');
    this.kind = kind;
  }
}

type Get = (path: string, params?: Record<string, string>) => Promise<Record<string, unknown> & { data: unknown[] }>;
export interface XClient { get: Get; checkBudget: (needed: number) => void }

export function xClient(
  credentials: XCredentials | { bearer: string }, fetcher: Fetcher, maxRequests: number, now: () => number, timeoutMs = TIMEOUT_MS,
): XClient {
  const signal = AbortSignal.timeout(timeoutMs);
  let remaining = maxRequests;
  let blocked: XAdsError | null = null;
  function checkBudget(needed: number) {
    if (blocked) throw blocked;
    if (needed > remaining) {
      blocked = new XAdsError('report_limit');
      throw blocked;
    }
  }
  const get: Get = async (path, params = {}) => {
    checkBudget(1);
    remaining--;
    const url = new URL(VERSION + path, ORIGIN);
    url.search = new URLSearchParams(params).toString();
    const authorization = 'bearer' in credentials ? 'Bearer ' + credentials.bearer : await signXRequest('GET', url, credentials, undefined, Math.floor(now() / 1000));
    // The whole report shares one deadline; once it passes, fail every later request too.
    const timedOut = () => {
      blocked = new XAdsError('timeout');
      return blocked;
    };
    if (signal.aborted) throw timedOut();
    let response: Response;
    try {
      response = await fetcher(url, {
        method: 'GET', headers: { Authorization: authorization, Accept: 'application/json' },
        redirect: REDIRECT_MODE, signal,
      });
    } catch {
      throw signal.aborted ? timedOut() : new XAdsError();
    }
    if (!successful(response)) {
      discard(response);
      if (response.status === 401 || response.status === 429 || response.status === 503) {
        // These failures can affect the whole grant. Do not fan out more
        // requests in this report or retry a rate-limited request.
        blocked = new XAdsError(response.status === 401 ? 'auth' : response.status === 429 ? 'rate_limit' : 'unavailable');
        throw blocked;
      }
      throw new XAdsError(response.status === 403 ? 'auth' : 'unavailable');
    }
    let payload: unknown;
    try {
      payload = await readJson(response, 2_000_000, signal);
    } catch {
      throw signal.aborted ? timedOut() : new XAdsError();
    }
    if (!isRecord(payload) || !Array.isArray(payload.data) || ('errors' in payload)) throw new XAdsError();
    return { ...payload, data: payload.data };
  };
  return { get, checkBudget };
}

async function list<T extends { id: string }>(
  get: Get, path: string, params: Record<string, string>, parse: (item: unknown) => T,
): Promise<T[]> {
  const seen = new Set<string>();
  const rows = new Map<string, T>();
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const result = await get(path, { ...params, count: String(PAGE_SIZE), ...(cursor === null ? {} : { cursor }) });
    if (result.data.length > PAGE_SIZE) throw new XAdsError();
    for (const item of result.data) {
      const parsed = parse(item);
      rows.set(parsed.id, parsed);
    }
    if (result.next_cursor === null) return [...rows.values()];
    if (typeof result.next_cursor !== 'string' || result.next_cursor.length === 0
      || result.next_cursor.length > 1024 || seen.has(result.next_cursor)) throw new XAdsError();
    cursor = result.next_cursor;
    seen.add(cursor);
  }
  throw new XAdsError('report_limit');
}

interface XAccount { id: string; name: string; timeZone: string | null; eligible: boolean }

export const discoverXAccounts = (get: Get) => list(get, '/accounts', {}, (item): XAccount => {
  if (!isRecord(item) || !isXId(item.id) || typeof item.name !== 'string' || !item.name.trim()
    || typeof item.deleted !== 'boolean' || typeof item.approval_status !== 'string') throw new XAdsError();
  return {
    id: item.id, name: item.name.slice(0, 1024),
    timeZone: typeof item.timezone === 'string' && item.timezone.length <= 64 ? item.timezone : null,
    eligible: item.deleted !== true && item.approval_status === 'ACCEPTED',
  };
});

interface XCampaign { id: string; name: string; currency: string | null; status: CampaignStatus | null }

function campaign(item: unknown): XCampaign {
  if (!isRecord(item) || !isXId(item.id) || typeof item.name !== 'string') throw new XAdsError();
  const status = item.deleted === true || item.entity_status === 'DELETED' ? 'removed'
    : item.entity_status === 'ACTIVE' ? 'active' : item.entity_status === 'PAUSED' ? 'paused' : null;
  const currency = typeof item.currency === 'string' && /^[A-Z]{3}$/.test(item.currency) ? item.currency : null;
  return { id: item.id, name: item.name.slice(0, 1024), currency, status };
}

function midnight(utcDay: number, timeZone: string | null): number {
  if (!timeZone) throw new XAdsError('timezone');
  try {
    const format = new Intl.DateTimeFormat('en-US', {
      timeZone, timeZoneName: 'longOffset', year: 'numeric', month: 'numeric', day: 'numeric',
    });
    const offset = (time: number) => {
      const zone = format.formatToParts(time).find(part => part.type === 'timeZoneName')?.value;
      if (zone === 'GMT') return 0;
      const match = zone?.match(/^GMT([+-])(\d\d):(\d\d)$/);
      if (!match) throw new XAdsError('timezone');
      return (match[1] === '-' ? -1 : 1) * (Number(match[2]) * HOUR + Number(match[3]) * 60_000);
    };
    const time = utcDay - offset(utcDay - offset(utcDay));
    if (time + offset(time) !== utcDay || time % HOUR !== 0) throw new XAdsError('timezone');
    return time;
  } catch {
    throw new XAdsError('timezone');
  }
}

function metric(value: unknown, signed = false): number {
  // X documents null as zero for an entity with no delivery in this interval.
  if (value === null) return 0;
  if (!Array.isArray(value) || value.length !== 1 || !Number.isSafeInteger(value[0])
    || (!signed && value[0] < 0)) throw new XAdsError();
  return value[0];
}

interface Stats { impressions: number; clicks: number; spend: number }
const emptyStats = (): Stats => ({ impressions: 0, clicks: 0, spend: 0 });

const iso = (time: number) => new Date(time).toISOString().replace('.000Z', 'Z');

async function addStats(
  get: Get, account: string, ids: string[], start: number, end: number, totals: Map<string, Stats>,
) {
  const { data } = await get('/stats/accounts/' + account, {
    entity: 'CAMPAIGN', entity_ids: ids.join(','), start_time: iso(start), end_time: iso(end),
    granularity: 'TOTAL', placement: X_PLACEMENT, metric_groups: 'ENGAGEMENT,BILLING',
  });
  const expected = new Set(ids);
  for (const item of data) {
    if (!isRecord(item) || typeof item.id !== 'string' || !expected.delete(item.id)
      || !Array.isArray(item.id_data) || item.id_data.length !== 1) throw new XAdsError();
    const entry: unknown = item.id_data[0];
    if (!isRecord(entry) || entry.segment !== null || !isRecord(entry.metrics)) throw new XAdsError();
    const previous = totals.get(item.id) ?? emptyStats();
    const stats = {
      impressions: previous.impressions + metric(entry.metrics.impressions),
      clicks: previous.clicks + metric(entry.metrics.clicks),
      spend: previous.spend + metric(entry.metrics.billed_charge_local_micro, true),
    };
    if (!Object.values(stats).every(Number.isSafeInteger)) throw new XAdsError();
    totals.set(item.id, stats);
  }
  if (expected.size) throw new XAdsError();
}

/**
 * One selected account's report: the account-time-zone window [start, end) and
 * the Active Entities lookups that select campaigns for it. X records metric
 * changes in hourly occurrence buckets that may apply to earlier dates (billing
 * settles for up to 14 days), so lookups cover the window plus up to 14 days
 * after it, clamped to the current whole hour and split into 90-day spans.
 * Analytics are only ever requested for [start, end).
 */
export interface XReportPlan {
  account: AccountRow; start: number; end: number; lookups: [number, number][]; ids: string[];
}

export function xReportPlan(account: AccountRow, window: DateWindow, now: number): XReportPlan {
  if (account.staleSince !== null) throw new XAdsError('stale_account');
  if (!isXId(account.customerId)) throw new XAdsError();
  const hour = Math.floor(now / HOUR) * HOUR;
  const start = midnight(Date.parse(window.start), account.timeZone);
  const end = Math.min(midnight(Date.parse(window.end) + DAY, account.timeZone), hour);
  const lookups: [number, number][] = [];
  const last = Math.min(end + SETTLEMENT, hour);
  for (let from = start; start < end && from < last; from += MAX_LOOKUP_RANGE) {
    lookups.push([from, Math.min(last, from + MAX_LOOKUP_RANGE)]);
  }
  return { account, start, end, lookups, ids: [] };
}

const ISO_INSTANT = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/;
function instant(value: unknown): number {
  const time = typeof value === 'string' && ISO_INSTANT.test(value) ? Date.parse(value) : NaN;
  if (!Number.isFinite(time)) throw new XAdsError();
  return time;
}

/** Fills plan.ids with campaigns whose ALL_ON_TWITTER activity overlaps the report window. */
export async function xActiveCampaigns(client: XClient, plan: XReportPlan): Promise<void> {
  const ids = new Set<string>();
  for (const [from, to] of plan.lookups) {
    const result = await client.get(`/stats/accounts/${plan.account.customerId}/active_entities`, {
      entity: 'CAMPAIGN', start_time: iso(from), end_time: iso(to),
    });
    // The endpoint is not paginated; a cursor would mean an incomplete set.
    if (result.next_cursor !== undefined && result.next_cursor !== null) throw new XAdsError();
    if (result.data.length > MAX_ACTIVE_ROWS) throw new XAdsError('report_limit');
    for (const item of result.data) {
      if (!isRecord(item) || !isXId(item.entity_id) || !Array.isArray(item.placements)
        || !item.placements.every(value => typeof value === 'string' && /^[A-Z_]{1,64}$/.test(value))) throw new XAdsError();
      const activityStart = instant(item.activity_start_time);
      const activityEnd = instant(item.activity_end_time);
      if (activityStart > activityEnd) throw new XAdsError();
      if (item.placements.includes(X_PLACEMENT) && activityStart < plan.end && activityEnd >= plan.start) ids.add(item.entity_id);
    }
  }
  plan.ids = [...ids];
}

const statsSlices = (plan: XReportPlan) => Math.ceil(Math.max(0, plan.end - plan.start) / MAX_STATS_RANGE);
/** Requests still needed after the lookups: metadata batches plus 20-ID x 7-day stats calls. */
export const xReportCost = (plan: XReportPlan) => plan.ids.length
  ? Math.ceil(plan.ids.length / MAX_METADATA_IDS) + Math.ceil(plan.ids.length / MAX_STATS_IDS) * statsSlices(plan) : 0;

/** Metadata for exactly these campaigns, including deleted ones; anything missing fails the account. */
async function campaignsById(get: Get, account: string, ids: string[]): Promise<Map<string, XCampaign>> {
  const found = new Map<string, XCampaign>();
  for (let index = 0; index < ids.length; index += MAX_METADATA_IDS) {
    const batch = ids.slice(index, index + MAX_METADATA_IDS);
    const result = await get(`/accounts/${account}/campaigns`, {
      campaign_ids: batch.join(','), with_deleted: 'true', count: String(METADATA_PAGE_SIZE),
    });
    if (result.next_cursor !== null) throw new XAdsError();
    const expected = new Set(batch);
    for (const item of result.data) {
      const parsed = campaign(item);
      if (!expected.delete(parsed.id)) throw new XAdsError();
      found.set(parsed.id, parsed);
    }
    if (expected.size) throw new XAdsError();
  }
  return found;
}

/** Runs tasks with bounded concurrency; stops starting new tasks after the first failure. */
async function pool(tasks: (() => Promise<void>)[], limit: number): Promise<void> {
  let next = 0;
  let failure: { error: unknown } | null = null;
  const worker = async () => {
    while (!failure && next < tasks.length) {
      try {
        await tasks[next++]!();
      } catch (error) {
        failure ??= { error };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
  if (failure) throw (failure as { error: unknown }).error;
}

export async function xPlanCampaigns(client: XClient, plan: XReportPlan): Promise<CampaignRow[]> {
  const { account, ids, start, end } = plan;
  if (!ids.length) return [];
  client.checkBudget(xReportCost(plan));
  const campaigns = await campaignsById(client.get, account.customerId, ids);
  const totals = new Map<string, Stats>();
  const tasks: (() => Promise<void>)[] = [];
  for (let index = 0; index < ids.length; index += MAX_STATS_IDS) {
    const batch = ids.slice(index, index + MAX_STATS_IDS);
    for (let from = start; from < end; from += MAX_STATS_RANGE) {
      const to = Math.min(end, from + MAX_STATS_RANGE);
      tasks.push(() => addStats(client.get, account.customerId, batch, from, to, totals));
    }
  }
  await pool(tasks, STATS_CONCURRENCY);
  return ids.flatMap(id => {
    const item = campaigns.get(id)!;
    const stats = totals.get(id) ?? emptyStats();
    if (!stats.impressions && !stats.clicks && !stats.spend) return [];
    if (!item.currency) throw new XAdsError();
    const digits = new Intl.NumberFormat('en-US', { style: 'currency', currency: item.currency })
      .resolvedOptions().maximumFractionDigits ?? 2;
    const spendMinor = Math.sign(stats.spend) * Math.round(Math.abs(stats.spend) / 10 ** (6 - digits));
    return [{
      id: item.id, name: item.name, platform: 'x', currency: item.currency, status: item.status,
      impressions: stats.impressions, clicks: stats.clicks, spendMinor, platformConversions: null,
      accountId: account.customerId, accountName: account.name, connectedAccountId: account.id,
    }];
  });
}
