import assert from 'node:assert/strict';
import { test } from 'node:test';
import { signXRequest } from '../src/lib/x-ads/oauth.ts';

test('OAuth 1.0a signs the X creating-a-signature example', async () => {
  const url = new URL('https://api.x.com/1.1/statuses/update.json?include_entities=true&status=Hello%20Ladies%20%2b%20Gentlemen%2c%20a%20signed%20OAuth%20request%21');
  const header = await signXRequest('POST', url, {
    consumerKey: 'xvz1evFS4wEEPTGEFPHBog',
    consumerSecret: 'kAcSOqF21Fu85e7zjz7ZN2U4ZRhfV3WpwPAoE3Z7kBw',
    accessToken: '370773112-GmHxMAgYyLbNEtIKZeRNFsMKPR9EyMZeS9weJAEb',
    accessTokenSecret: 'LswwdoUaIvS8ltyTt5jkRh4J50vUPVVHtR2YPi5kE',
  }, 'kYjzVBB8Y0ZFabxSWbWovY3uYSQ2pTgmZeNu2VS4cg', 1318622958);
  assert.match(header, /oauth_signature="Ls93hJiZbQ3akF3HF3x1Bz8%2FzU4%3D"/);
});

import { appCampaignsResponse } from '../src/lib/app-report.ts';
import { campaignDetailResponse } from '../src/lib/campaign-detail.ts';
import { applyProjectGroups, projectsSummary } from '../src/lib/projects.ts';
import { sourcesSummary } from '../src/lib/sources.ts';
import { changeXSource, xAccountsResponse } from '../src/lib/x-ads/service.ts';
import { campaignsCsv } from '../src/client/lib/columns.ts';
import { campaignKey, campaignValue, interpretResponse } from '../src/client/lib/report.ts';
import type { ProjectsSummary } from '../src/client/lib/projects.ts';
import type { SourcesSummary, XAccountList } from '../src/client/lib/sources.ts';
import { validateDashboardSearch } from '../src/client/lib/search.ts';
import { fakeGoogle } from './fixtures/google.ts';
import { ADMIN, MEMBER, ORIGIN, connectGoogle, context, post, testEnv } from './helpers/app.ts';
import { createTestD1 } from './helpers/d1.ts';

const credentials = {
  consumerKey: 'fixture-x-app-key',
  consumerSecret: 'fixture-x-app-secret',
  accessToken: 'fixture-x-owner-token',
  accessTokenSecret: 'fixture-x-owner-token-secret',
};
const time = () => Date.parse('2026-11-20T19:15:42Z');
const xAccount = (id: string, name: string, timezone: string) => ({
  id, name, timezone, deleted: false, approval_status: 'ACCEPTED',
});
const personal = xAccount('x1alpha', 'Personal test account', 'America/New_York');
const studio = xAccount('x2bravo', 'RapidWombat test account', 'Europe/Lisbon');

/** One recorded change: the hour bucket it was recorded in and the time it applies to. */
interface Change { id: string; recorded: string; applies: string; placements?: string[]; impressions?: number; clicks?: number; spend: number }
type Failure = 'redirect' | 'cycle' | 'rate' | 'auth' | 'stats' | 'incomplete' | 'budget'
  | 'active_cursor' | 'active_malformed' | 'active_no_data' | 'active_bad_time' | 'active_empty' | 'metadata_missing'
  | 'metadata_cursor' | null;

function scenario() {
  const d1 = createTestD1();
  const google = fakeGoogle();
  const calls: URL[] = [];
  const nonces = new Set<string>();
  let failure: Failure = null;
  let catalog = [personal, studio];
  let campaignIds = ['same42'];
  // Sparse-history mode: lifetime campaigns per account and their recorded changes.
  let history: Record<string, { lifetime: string[]; changes: Change[] }> | null = null;
  const hour = Math.floor(time() / 3_600_000) * 3_600_000;
  // Every external call in order, with its redirect mode; non-X hosts go to `other`.
  const log: { host: string; redirect: RequestRedirect | undefined }[] = [];
  let other: typeof fetch = (input, init) => google.fetch(input, init);
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    log.push({ host: url.hostname, redirect: init?.redirect });
    if (url.hostname !== 'ads-api.x.com') return other(input, init);
    calls.push(url);
    assert.equal(url.origin, 'https://ads-api.x.com');
    assert.equal(init?.method, 'GET');
    assert.equal(init?.redirect, 'manual');
    assert.equal(init?.body, undefined);
    const auth = new Headers(init?.headers).get('Authorization') ?? '';
    assert.match(auth, /^OAuth /);
    assert.match(auth, /oauth_signature_method="HMAC-SHA1"/);
    assert.ok(auth.includes('oauth_token="' + credentials.accessToken + '"'));
    const nonce = auth.match(/oauth_nonce="([^"]+)"/)?.[1];
    assert.ok(nonce && !nonces.has(nonce));
    nonces.add(nonce);
    for (const value of Object.values(credentials)) assert.ok(!url.href.includes(value));
    const providerError = () => Response.json({ errors: Object.values(credentials) }, { status: 500 });
    if (url.pathname === '/12/accounts') {
      const cursor = url.searchParams.get('cursor');
      if (failure === 'redirect') return new Response('sensitive provider text', {
        status: 302, headers: { Location: 'https://redirect.example.test/' },
      });
      if (failure === 'rate') return Response.json({ errors: ['rate'] }, { status: 429 });
      if (failure === 'auth') return Response.json({ errors: [credentials.accessToken] }, { status: 403 });
      if (failure === 'incomplete' && cursor) return providerError();
      if (failure === 'cycle' && cursor) return Response.json({ data: [], next_cursor: cursor });
      if (failure === 'budget') return Response.json({ data: [], next_cursor: String(calls.length) });
      return Response.json(cursor
        ? { data: catalog.slice(1), next_cursor: null }
        : { data: catalog.slice(0, 1), next_cursor: catalog.length > 1 ? 'page+2/=' : null });
    }
    const parts = url.pathname.split('/');
    const id = parts.at(/\/(campaigns|active_entities)$/.test(url.pathname) ? -2 : -1);
    assert.ok(id === personal.id || id === studio.id);
    const changes = history?.[id]?.changes;
    const lifetime = history?.[id]?.lifetime ?? campaignIds;
    if (url.pathname === `/12/stats/accounts/${id}/active_entities`) {
      assert.deepEqual([...url.searchParams.keys()].sort(), ['end_time', 'entity', 'start_time']);
      assert.equal(url.searchParams.get('entity'), 'CAMPAIGN');
      const from = Date.parse(url.searchParams.get('start_time')!);
      const to = Date.parse(url.searchParams.get('end_time')!);
      assert.ok(from % 3_600_000 === 0 && to % 3_600_000 === 0 && from < to && to <= hour);
      assert.ok(to - from <= 90 * 86_400_000);
      if (failure === 'active_cursor') return Response.json({ data: [], next_cursor: 'more' });
      if (failure === 'active_no_data') return Response.json({ request: { params: {} } });
      if (failure === 'active_empty') return Response.json({ request: { params: {} }, data: [] });
      const at = (value: number) => new Date(value).toISOString().replace('.000Z', 'Z');
      const data = changes
        ? changes.filter(change => Date.parse(change.recorded) >= from && Date.parse(change.recorded) < to).map(change => ({
          entity_id: change.id, activity_start_time: change.applies, activity_end_time: change.applies,
          placements: change.placements ?? ['ALL_ON_TWITTER'],
        }))
        : campaignIds.map(campaignId => ({
          entity_id: campaignId, activity_start_time: at(from), activity_end_time: at(to - 1000), placements: ['ALL_ON_TWITTER'],
        }));
      if (failure === 'active_malformed') return Response.json({ data: data.map(({ placements: _, ...rest }) => rest) });
      if (failure === 'active_bad_time') return Response.json({ data: data.map(item => ({ ...item, activity_start_time: '2026-11-10' })) });
      return Response.json({ request: { params: {} }, data });
    }
    if (url.pathname === `/12/accounts/${id}/campaigns`) {
      assert.equal(url.searchParams.get('with_deleted'), 'true');
      const requested = url.searchParams.get('campaign_ids')?.split(',') ?? [];
      assert.ok(requested.length >= 1 && requested.length <= 100, 'metadata only for bounded campaign_ids batches');
      assert.ok(Number(url.searchParams.get('count')) >= requested.length);
      const known = requested.filter(campaignId => lifetime.includes(campaignId));
      if (failure === 'metadata_missing') known.pop();
      return Response.json({ next_cursor: failure === 'metadata_cursor' ? 'more' : null, data: known.map(campaignId => ({
        id: campaignId, name: `Campaign in ${id}`, currency: id === personal.id ? 'JPY' : 'KWD',
        entity_status: campaignId.startsWith('gone') ? 'DELETED' : 'PAUSED', deleted: campaignId.startsWith('gone'),
      })) });
    }
    assert.equal(url.pathname, `/12/stats/accounts/${id}`);
    assert.equal(url.searchParams.get('placement'), 'ALL_ON_TWITTER');
    assert.equal(url.searchParams.get('metric_groups'), 'ENGAGEMENT,BILLING');
    assert.equal(url.searchParams.get('entity'), 'CAMPAIGN');
    assert.equal(url.searchParams.get('granularity'), 'TOTAL');
    const ids = url.searchParams.get('entity_ids')?.split(',') ?? [];
    assert.ok(ids.length >= 1 && ids.length <= 20 && ids.every(id => lifetime.includes(id)));
    if (failure === 'stats' && id === studio.id) return providerError();
    if (changes) {
      const from = Date.parse(url.searchParams.get('start_time')!);
      const to = Date.parse(url.searchParams.get('end_time')!);
      return Response.json({ data: ids.map(campaignId => {
        const hit = changes.filter(change => change.id === campaignId
          && Date.parse(change.applies) >= from && Date.parse(change.applies) < to);
        const sum = (key: 'impressions' | 'clicks' | 'spend') => hit.length ? [hit.reduce((total, change) => total + (change[key] ?? 0), 0)] : null;
        return { id: campaignId, id_data: [{ segment: null, metrics: {
          impressions: sum('impressions'), clicks: sum('clicks'), billed_charge_local_micro: sum('spend'),
        } }] };
      }) });
    }
    return Response.json({ data: ids.map(campaignId => ({ id: campaignId, id_data: [{ segment: null, metrics: {
      impressions: [id === personal.id ? 10 : 20], clicks: [2], billed_charge_local_micro: [1_234_501],
    } }] })) });
  };
  const env = testEnv(d1.db);
  const admin = context(env, ADMIN, fetcher, time);
  const member = context(env, MEMBER, fetcher, time);
  const write = (action: Parameters<typeof changeXSource>[2], body?: unknown) =>
    changeXSource(post('/api/sources/x/' + action, { body }), admin, action);
  const range = 'start=2026-11-10&end=2026-11-12';
  const report = (query = '') => appCampaignsResponse(new URL(`${ORIGIN}/api/campaigns.json?${range}&${query}`), member);
  return { d1, calls, log, google, admin, member, write, report, setFailure: (value: Failure) => { failure = value; },
    setOther: (value: typeof fetch) => { other = value; },
    setCatalog: (value: typeof catalog) => { catalog = value; },
    setCampaignIds: (value: string[]) => { campaignIds = value; },
    setHistory: (value: typeof history) => { history = value; } };
}

test('one X grant discovers both accounts and serves scoped application reports and export', async () => {
  const { calls, admin, member, write, report } = scenario();
  const setup = await write('setup', credentials);
  assert.equal(setup.status, 200);
  assert.equal(setup.headers.get('Cache-Control'), 'private, no-store');
  const setupBody = await setup.json() as XAccountList;
  assert.deepEqual(setupBody.accounts.map((account: { id: string }) => account.id).sort(), [personal.id, studio.id]);
  assert.equal(calls[1]?.searchParams.get('cursor'), 'page+2/=');
  assert.equal((await report('platform=x')).status, 503);
  assert.equal(calls.length, 2);
  assert.equal((await write('accounts', { accountIds: [personal.id, studio.id] })).status, 200);

  const sources = await (await sourcesSummary(member)).json() as SourcesSummary;
  assert.equal(sources.x.connection?.selectedAccounts, 2);
  const { accounts } = await (await projectsSummary(member)).json() as ProjectsSummary;
  const p = accounts.find((account: { customerId: string }) => account.customerId === personal.id)!;
  const s = accounts.find((account: { customerId: string }) => account.customerId === studio.id)!;
  assert.equal(p.platform, 'x');
  assert.equal(s.platform, 'x');
  assert.notEqual(p.id, s.id);
  const groups = [{ name: 'Personal', accountIds: [p.id] }, { name: 'RapidWombat', accountIds: [s.id] }];
  const applied = await applyProjectGroups(post('/api/projects/apply', { body: { groups } }), admin);
  assert.equal(applied.status, 200);
  const { projects } = await applied.json() as ProjectsSummary;
  const projectId = projects.find((project: { name: string }) => project.name === 'Personal')!.id;
  const before = calls.length;
  const project = await interpretResponse(await report(`project=${projectId}`));
  assert.deepEqual(project.sources.map(source => source.platform), ['x']);
  assert.deepEqual(project.campaigns?.map(row => row.connectedAccountId), [p.id]);
  assert.ok(calls.slice(before).every(url => url.pathname.includes(personal.id)));
  const stats = calls.at(-1)!;
  assert.equal(stats.searchParams.get('start_time'), '2026-11-10T05:00:00Z');
  assert.equal(stats.searchParams.get('end_time'), '2026-11-13T05:00:00Z');
  const other = await interpretResponse(await report(`platform=x&account=${s.id}`));
  assert.deepEqual(other.campaigns?.map(row => row.connectedAccountId), [s.id]);
  assert.equal((await report(`project=${projectId}&account=${s.id}`)).status, 400);
  assert.equal((await report(`platform=x&account=${crypto.randomUUID()}`)).status, 400);

  const mixed = await interpretResponse(await report('platform=x'));
  assert.deepEqual(mixed.totals?.spendByCurrency, [
    { currency: 'JPY', spendMinor: 1 }, { currency: 'KWD', spendMinor: 1235 },
  ]);
  assert.equal(mixed.totals?.platformConversions.x, null);
  const rows = mixed.campaigns!;
  assert.equal(rows[0]!.id, rows[1]!.id);
  assert.notEqual(campaignKey(rows[0]!), campaignKey(rows[1]!));
  assert.equal(campaignValue(rows[0]!, 'conversionRate'), null);
  const csv = campaignsCsv(rows, ['spend', 'conversions']);
  assert.deepEqual(csv.rows[0], ['X Ads', personal.name, personal.id, 'same42',
    'Campaign in ' + personal.id, 'JPY', 'ALL_ON_TWITTER', 1, null]);
  assert.equal(validateDashboardSearch({ platform: 'x' }).platform, 'x');
  const unsupported = await campaignDetailResponse(member, new URL(ORIGIN), 'x', 'same42');
  assert.equal(unsupported.status, 404);
  assert.match(await unsupported.text(), /drill-down is unavailable/);
});

test('admin/origin guards, credential encryption and failure-safe discovery preserve project state', async () => {
  const { d1, calls, admin, member, write, report, setFailure, setCatalog } = scenario();
  for (const action of ['setup', 'discover', 'accounts', 'disconnect'] as const) {
    const path = '/api/sources/x/' + action;
    assert.equal((await changeXSource(post(path, { body: credentials }), member, action)).status, 403);
    assert.equal((await changeXSource(post(path, { origin: 'https://other.example.test', body: credentials }), admin, action)).status, 403);
    assert.equal((await changeXSource(post(path, { origin: null, body: credentials }), admin, action)).status, 403);
    assert.equal((await changeXSource(post(path, { headers: { 'Sec-Fetch-Site': 'same-site' }, body: credentials }), admin, action)).status, 403);
  }
  assert.equal(calls.length, 0);
  assert.equal((await write('setup', { ...credentials, extra: credentials.accessToken })).status, 400);
  assert.equal((await write('setup', credentials)).status, 200);
  assert.equal((await write('accounts', { accountIds: [personal.id] })).status, 200);
  assert.equal((await write('accounts', { accountIds: [personal.id, 'missing'] })).status, 409);
  assert.equal((await write('accounts', { accountIds: [personal.id] })).status, 200);
  const { accounts } = await (await projectsSummary(member)).json() as ProjectsSummary;
  const account = accounts[0]!;
  assert.equal((await applyProjectGroups(post('/api/projects/apply', {
    body: { groups: [{ name: 'Assigned', accountIds: [account.id] }] },
  }), admin)).status, 200);
  const tables = ['connection', 'connected_account', 'project_account'];
  const snapshot = () => tables.map(table => d1.rows(table));
  const before = snapshot();
  const responses = [JSON.stringify(before), await (await xAccountsResponse(member)).text(), await (await sourcesSummary(member)).text()];
  for (const failure of ['redirect', 'cycle', 'rate', 'auth', 'incomplete', 'budget'] as const) {
    setFailure(failure);
    const refresh = await write('discover');
    assert.equal(refresh.status, failure === 'auth' ? 409 : failure === 'rate' ? 429 : 502);
    responses.push(await refresh.text());
    assert.deepEqual(snapshot(), before);
  }
  assert.match(String(d1.rows('connection')[0]?.refresh_token_ciphertext), /^v1\./);
  for (const response of responses) for (const value of Object.values(credentials)) assert.ok(!response.includes(value));
  setFailure(null);
  setCatalog([studio]);
  assert.equal((await write('setup', credentials)).status, 409);
  assert.deepEqual(snapshot(), before);
  assert.equal((await write('discover')).status, 200);
  const stale = d1.rows('connected_account').find(row => row.customer_id === personal.id)!;
  assert.equal(stale.id, account.id);
  assert.equal(stale.selected, 1);
  assert.equal(stale.stale_since, time());
  assert.deepEqual(d1.rows('project_account'), before[2]);
  const noRequests = calls.length;
  assert.equal((await report('platform=x')).status, 503);
  assert.equal(calls.length, noRequests);
  setCatalog([personal, studio]);
  assert.equal((await write('discover')).status, 200);
  assert.equal(d1.rows('connected_account').find(row => row.customer_id === personal.id)?.id, account.id);
  assert.equal((await report('platform=x')).status, 200);
  assert.equal((await write('accounts', { accountIds: [] })).status, 200);
  assert.deepEqual(d1.rows('project_account'), before[2]);
  assert.equal((await write('disconnect')).status, 200);
  assert.equal(d1.rows('project_account').length, 0);
});

test('X failure leaves Google figures available and a filtered healthy account still reports', async () => {
  const { admin, member, google, write, report, calls, setFailure } = scenario();
  assert.equal((await connectGoogle(admin, google)).status, 303);
  const { selectGoogleAccounts } = await import('../src/lib/google-ads/service.ts');
  assert.equal((await selectGoogleAccounts(post('/api/sources/google/accounts', {
    body: { customerIds: ['4445556666'] },
  }), admin)).status, 200);
  assert.equal((await write('setup', credentials)).status, 200);
  assert.equal((await write('accounts', { accountIds: [personal.id, studio.id] })).status, 200);
  setFailure('stats');
  const mixed = await interpretResponse(await report(''));
  assert.equal(mixed.status, 'partial');
  assert.equal(mixed.totals, null);
  assert.ok(mixed.campaigns?.length && mixed.campaigns.every(row => row.platform === 'google'));
  const x = mixed.sources.find(source => source.platform === 'x')!;
  assert.equal(x.status, 'unavailable');
  assert.deepEqual(x.accounts?.map(account => account.status), ['available', 'unavailable']);
  const { accounts } = await (await projectsSummary(member)).json() as ProjectsSummary;
  const a = accounts.find((account: { customerId: string }) => account.customerId === personal.id)!;
  const before = calls.length;
  assert.equal((await report(`platform=x&account=${a.id}`)).status, 200);
  assert.deepEqual(calls.slice(before).map(url => url.pathname), [
    `/12/stats/accounts/${personal.id}/active_entities`, `/12/accounts/${personal.id}/campaigns`, `/12/stats/accounts/${personal.id}`,
  ]);
});

const isStats = (url: URL) => /^\/12\/stats\/accounts\/[^/]+$/.test(url.pathname);
const isLookup = (url: URL) => url.pathname.endsWith('/active_entities');
const byStart = (a: URL, b: URL) => a.searchParams.get('start_time')!.localeCompare(b.searchParams.get('start_time')!)
  || a.searchParams.get('entity_ids')!.localeCompare(b.searchParams.get('entity_ids')!);

test('X stats split a long window into at most seven days and round once per campaign', async () => {
  const { member, calls, write } = scenario();
  assert.equal((await write('setup', credentials)).status, 200);
  assert.equal((await write('accounts', { accountIds: [personal.id] })).status, 200);
  const url = new URL(ORIGIN + '/api/campaigns.json?platform=x&start=2026-10-28&end=2026-11-05');
  const report = await interpretResponse(await appCampaignsResponse(url, member));
  const stats = calls.filter(isStats).sort(byStart);
  assert.equal(stats.length, 2);
  const first = stats[0]!.searchParams;
  const second = stats[1]!.searchParams;
  assert.equal(first.get('start_time'), '2026-10-28T04:00:00Z');
  assert.equal(first.get('end_time'), second.get('start_time'));
  assert.equal(second.get('end_time'), '2026-11-06T05:00:00Z');
  for (const params of [first, second]) {
    assert.ok(Date.parse(params.get('end_time')!) - Date.parse(params.get('start_time')!) <= 7 * 86_400_000);
  }
  // Lookups cover the window plus 14 settlement days, clamped to the current whole hour.
  const lookup = calls.find(isLookup)!.searchParams;
  assert.equal(lookup.get('start_time'), '2026-10-28T04:00:00Z');
  assert.equal(lookup.get('end_time'), '2026-11-20T05:00:00Z');
  assert.equal(report.campaigns?.[0]?.spendMinor, 2);
});

test('X stats batch 20 campaigns, metadata 100 IDs, and enforce the report budget', async () => {
  const { calls, member, write, report, setCampaignIds } = scenario();
  assert.equal((await write('setup', credentials)).status, 200);
  assert.equal((await write('accounts', { accountIds: [personal.id] })).status, 200);
  setCampaignIds(Array.from({ length: 101 }, (_, index) => 'campaign' + index));
  const data = await interpretResponse(await report('platform=x'));
  assert.equal(data.campaigns?.length, 101);
  const size = (key: string) => (url: URL) => url.searchParams.get(key)?.split(',').length;
  assert.deepEqual(calls.filter(isStats).map(size('entity_ids')).sort((a, b) => b! - a!), [20, 20, 20, 20, 20, 1]);
  assert.deepEqual(calls.filter(url => url.pathname.endsWith('/campaigns')).map(size('campaign_ids')), [100, 1]);
  const before = calls.length;
  setCampaignIds(Array.from({ length: 81 }, (_, index) => 'campaign' + index));
  const large = await interpretResponse(await appCampaignsResponse(new URL(ORIGIN + '/api/campaigns.json?platform=x&days=90'), member));
  const made = calls.slice(before);
  assert.ok(made.length >= 1 && made.every(isLookup), 'check the planned budget before metadata and stats');
  assert.equal(large.sources[0]?.detail, 'report_limit');
  assert.equal(large.campaigns, null);
});

test('two X accounts with 160 lifetime campaigns report sparse 30- and 90-day history', async () => {
  const { calls, member, write, setHistory } = scenario();
  assert.equal((await write('setup', credentials)).status, 200);
  assert.equal((await write('accounts', { accountIds: [personal.id, studio.id] })).status, 200);
  const lifetime = (prefix: string) => [
    ...Array.from({ length: 150 }, (_, index) => `old${prefix}${index}`),
    ...Array.from({ length: 10 }, (_, index) => `gone${prefix}${index}`),
  ];
  setHistory({
    [personal.id]: { lifetime: lifetime('p'), changes: [
      // Live campaigns in October.
      { id: 'oldp1', recorded: '2026-10-05T12:00:00Z', applies: '2026-10-05T11:30:00Z', impressions: 100, clicks: 5, spend: 3_000_000 },
      { id: 'oldp2', recorded: '2026-10-20T03:00:00Z', applies: '2026-10-20T02:10:00Z', impressions: 50, clicks: 1, spend: 1_000_000 },
      // A deleted campaign credited after the window for October delivery.
      { id: 'gonep3', recorded: '2026-11-05T09:00:00Z', applies: '2026-10-12T08:00:00Z', spend: -2_400_000 },
      // An adjustment recorded in October that applies to September only.
      { id: 'oldp4', recorded: '2026-10-02T09:00:00Z', applies: '2026-09-20T08:00:00Z', spend: -100_000 },
      // Publisher-network-only activity is not requested.
      { id: 'oldp5', recorded: '2026-10-10T09:00:00Z', applies: '2026-10-10T08:00:00Z', placements: ['PUBLISHER_NETWORK'], spend: 1 },
      // Delivery in late August only appears in the 90-day report.
      { id: 'oldp6', recorded: '2026-08-25T10:00:00Z', applies: '2026-08-25T09:00:00Z', impressions: 7, clicks: 0, spend: 500_000 },
    ] },
    [studio.id]: { lifetime: lifetime('s'), changes: [
      { id: 'olds1', recorded: '2026-10-15T12:00:00Z', applies: '2026-10-15T11:00:00Z', impressions: 30, clicks: 3, spend: 4_500_000 },
      // Recorded more than 14 days after the 30-day window: outside its lookups.
      { id: 'gones2', recorded: '2026-11-19T09:00:00Z', applies: '2026-10-29T08:00:00Z', spend: -1_000 },
    ] },
  });
  const run = async (query: string) => {
    const before = calls.length;
    const data = await interpretResponse(await appCampaignsResponse(new URL(`${ORIGIN}/api/campaigns.json?platform=x&${query}`), member));
    return { data, made: calls.slice(before) };
  };

  const month = await run('start=2026-10-01&end=2026-10-30');
  assert.equal(month.data.status, 'available');
  const rows = (report: typeof month.data) => report.campaigns!.map(row => [row.accountId, row.id, row.status, row.spendMinor, row.impressions]);
  assert.deepEqual(rows(month.data), [
    [personal.id, 'oldp1', 'paused', 3, 100], [personal.id, 'oldp2', 'paused', 1, 50], [personal.id, 'gonep3', 'removed', -2, 0],
    [studio.id, 'olds1', 'paused', 4500, 30],
  ]);
  // Per account: 1 lookup, 1 metadata batch, 3 IDs x 5 weekly slices = 1 stats chunk x 5.
  const lookups = month.made.filter(isLookup);
  assert.deepEqual(lookups.map(url => [url.searchParams.get('start_time'), url.searchParams.get('end_time')]), [
    ['2026-10-01T04:00:00Z', '2026-11-14T04:00:00Z'], ['2026-09-30T23:00:00Z', '2026-11-14T00:00:00Z'],
  ]);
  assert.equal(month.made.length, 14);
  assert.ok(month.made.slice(0, 2).every(isLookup), 'all lookups happen before metadata and stats');
  const statsIds = new Set(month.made.filter(isStats).flatMap(url => url.searchParams.get('entity_ids')!.split(',')));
  assert.deepEqual([...statsIds].sort(), ['gonep3', 'oldp1', 'oldp2', 'olds1']);
  for (const url of month.made.filter(isStats)) {
    const [start, end] = url.pathname.includes(personal.id)
      ? ['2026-10-01T04:00:00Z', '2026-10-31T04:00:00Z'] : ['2026-09-30T23:00:00Z', '2026-10-31T00:00:00Z'];
    assert.ok(url.searchParams.get('start_time')! >= start && url.searchParams.get('end_time')! <= end, 'stats stay inside the report dates');
  }

  const quarter = await run('days=90');
  assert.equal(quarter.data.status, 'available');
  // The September adjustment and August delivery now fall inside the report dates.
  assert.deepEqual(rows(quarter.data).map(row => row[1]).sort(), ['gonep3', 'gones2', 'oldp1', 'oldp2', 'oldp4', 'oldp6', 'olds1']);
  assert.ok(quarter.made.length <= 40);
  for (const url of quarter.made.filter(isLookup)) {
    const span = Date.parse(url.searchParams.get('end_time')!) - Date.parse(url.searchParams.get('start_time')!);
    assert.ok(span <= 90 * 86_400_000);
  }
  assert.ok(!quarter.made.some(url => url.pathname.endsWith('/campaigns') && !url.searchParams.has('campaign_ids')),
    'never lists every lifetime campaign');
});

test('X rejects malformed or incomplete Active Entities and metadata responses', async () => {
  const { calls, write, report, setFailure } = scenario();
  assert.equal((await write('setup', credentials)).status, 200);
  assert.equal((await write('accounts', { accountIds: [personal.id] })).status, 200);
  for (const failure of ['active_cursor', 'active_malformed', 'active_no_data', 'active_bad_time', 'metadata_missing', 'metadata_cursor'] as const) {
    setFailure(failure);
    const before = calls.length;
    const data = await interpretResponse(await report('platform=x'));
    assert.equal(data.campaigns, null, failure);
    assert.equal(data.sources[0]?.status, 'unavailable', failure);
    assert.equal(data.sources[0]?.detail, undefined, failure);
    assert.ok(!calls.slice(before).some(isStats), `${failure} never reaches stats`);
  }
  setFailure('active_empty');
  const before = calls.length;
  const empty = await interpretResponse(await report('platform=x'));
  assert.equal(empty.sources[0]?.status, 'available');
  assert.deepEqual(empty.campaigns, []);
  assert.deepEqual(calls.slice(before).map(isLookup), [true]);
});

test('an X timeout fails the report as actionable and blocks later requests', async () => {
  const { xClient, xReportPlan, xActiveCampaigns } = await import('../src/lib/x-ads/provider.ts');
  let requests = 0;
  const hanging: typeof fetch = (_input, init) => {
    requests++;
    return new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)));
  };
  const client = xClient(credentials, hanging, 40, time, 20);
  const account = {
    id: crypto.randomUUID(), customerId: personal.id, name: personal.name, timeZone: 'UTC', staleSince: null,
  } as Parameters<typeof xReportPlan>[0];
  const plan = xReportPlan(account, { start: '2026-11-10', end: '2026-11-12' }, time());
  await assert.rejects(xActiveCampaigns(client, plan), { kind: 'timeout' });
  await assert.rejects(client.get('/accounts'), { kind: 'timeout' });
  assert.equal(requests, 1);
});

test('one fetch budget per report: Google and Meta run first, X only on what they left and never past it', async () => {
  const { fetchBudget, FetchBudgetExceeded, REPORT_FETCH_LIMIT } = await import('../src/lib/reporting.ts');
  const { selectGoogleAccounts } = await import('../src/lib/google-ads/service.ts');
  const { selectMetaAccounts } = await import('../src/lib/meta-ads/service.ts');
  const { fakeMeta, META_ACCOUNTS } = await import('./fixtures/meta.ts');
  const { connectMeta, providerFetch } = await import('./helpers/app.ts');
  assert.equal(REPORT_FETCH_LIMIT, 49);

  // The budget itself: counted per call, shared by leases, refused calls never reach the fetcher.
  let reached = 0;
  const budget = fetchBudget(async () => { reached++; return new Response('{}'); }, 2);
  const [first, second] = [budget.lease(), budget.lease()];
  await first.fetcher('https://example.test/');
  first.close();
  await assert.rejects(first.fetcher('https://example.test/'), FetchBudgetExceeded);
  await second.fetcher('https://example.test/');
  await assert.rejects(second.fetcher('https://example.test/'), FetchBudgetExceeded);
  assert.deepEqual([reached, budget.remaining()], [2, 0]);

  const { admin, google, calls, log, write, report, setOther } = scenario();
  const meta = fakeMeta();
  const route = providerFetch(google, meta);
  // Empty leading pages make Google and Meta spend more requests on the same fixture data.
  const pad = { google: 0, meta: 0 };
  setOther(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname.endsWith('/googleAds:search')) {
      const body = JSON.parse(String(init!.body)) as { pageToken?: string };
      const page = body.pageToken?.startsWith('pad-') ? Number(body.pageToken.slice(4)) : body.pageToken ? null : 0;
      if (page !== null && page < pad.google) {
        return Response.json({ results: [], fieldMask: 'campaign.id', nextPageToken: `pad-${page + 1}` });
      }
      delete body.pageToken;
      if (page !== null) return route(input, { ...init, body: JSON.stringify(body) });
    }
    if (url.hostname === 'graph.facebook.com' && url.pathname.endsWith('/insights')) {
      const after = url.searchParams.get('after');
      const page = after?.startsWith('pad-') ? Number(after.slice(4)) : after ? null : 0;
      if (page !== null && page < pad.meta) {
        return Response.json({ data: [], paging: { cursors: { after: `pad-${page + 1}` }, next: 'https://graph.facebook.com/next' } });
      }
      if (page !== null) url.searchParams.delete('after');
      return route(url.href, init);
    }
    return route(input, init);
  });
  assert.equal((await connectGoogle(admin, google)).status, 303);
  assert.equal((await selectGoogleAccounts(post('/api/sources/google/accounts', {
    body: { customerIds: ['4445556666', '7778889999'] },
  }), admin)).status, 200);
  assert.equal((await connectMeta(admin, meta)).status, 303);
  assert.equal((await selectMetaAccounts(post('/api/sources/meta/accounts', {
    body: { accountIds: [META_ACCOUNTS.store!.id, META_ACCOUNTS.brand!.id] },
  }), admin)).status, 200);
  assert.equal((await write('setup', credentials)).status, 200);
  assert.equal((await write('accounts', { accountIds: [personal.id, studio.id] })).status, 200);

  const isX = (call: { host: string }) => call.host === 'ads-api.x.com';
  const run = async (query: string) => {
    const [from, xFrom] = [log.length, calls.length];
    const response = await report(query);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const data: any = await response.json();
    const made = log.slice(from);
    assert.ok(made.length <= REPORT_FETCH_LIMIT, `${made.length} external calls`);
    assert.ok(made.every(call => call.redirect === 'manual'), 'every provider fetch uses manual redirects');
    const firstX = made.findIndex(isX);
    assert.ok(firstX === -1 || made.slice(firstX).every(isX), 'X starts only after Google and Meta are done');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const source = (platform: string) => data.sources.find((item: any) => item.platform === platform);
    return { status: response.status, data, made, source, upstream: made.filter(call => !isX(call)).length, x: calls.slice(xFrom) };
  };

  // Uncontended: Google 1 + 2x2, Meta 2 + 1 + 2 statuses, X 2 lookups + 2 metadata + 2 stats.
  const calm = await run('');
  assert.equal(calm.data.status, 'available');
  assert.deepEqual([calm.upstream, calm.x.length], [10, 6]);

  // Google 1 + 2x10 = 21, Meta 2x10 + 5 = 25: 3 left. X's 2 lookups fit, then report_limit before metadata/stats.
  Object.assign(pad, { google: 8, meta: 10 });
  const squeezed = await run('');
  assert.equal(squeezed.status, 200);
  assert.equal(squeezed.data.status, 'partial');
  assert.deepEqual(['google', 'meta'].map(platform => squeezed.source(platform).status), ['available', 'available']);
  assert.equal(squeezed.upstream, 46);
  assert.deepEqual(squeezed.x.map(isLookup), [true, true]);
  assert.deepEqual([squeezed.source('x').status, squeezed.source('x').detail], ['unavailable', 'report_limit']);

  // Meta 27: 1 left, fewer than X's lookups, so X makes no request at all.
  pad.meta = 11;
  const tight = await run('');
  assert.deepEqual([tight.upstream, tight.x.length, tight.source('x').detail], [48, 0, 'report_limit']);
  assert.deepEqual(['google', 'meta'].map(platform => tight.source(platform).status), ['available', 'available']);

  // Google and Meta alone want 21 + 45: the 49 still hold, the result is an ordinary partial report.
  pad.meta = 20;
  const over = await run('');
  assert.deepEqual([over.upstream, over.x.length], [REPORT_FETCH_LIMIT, 0]);
  assert.ok([200, 503].includes(over.status));
  assert.ok(['partial', 'unavailable'].includes(over.data.status));
  assert.equal(over.data.totals, null);
  assert.ok(['google', 'meta'].some(platform => over.source(platform).status === 'unavailable'));
  assert.equal(over.source('x').detail, 'report_limit');

  // X alone: Google and Meta are not contacted and X keeps its own 40-request cap.
  const only = await run('platform=x');
  assert.deepEqual([only.status, only.data.status, only.upstream, only.x.length], [200, 'available', 0, 6]);
});
