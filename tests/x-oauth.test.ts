import { sendPurchase } from '../src/lib/x-ads/purchase.ts';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import { mcp } from '../src/lib/mcp/server.ts';
import { MCP_PATH } from '../src/lib/grant-model.ts';
import { grants } from '../src/lib/grants.ts';
import { execute } from '../src/lib/mcp/tools.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pkceChallenge } from '../src/lib/crypto.ts';
import { catalog, policy } from '../src/lib/x-ads/catalog.ts';
import { SCOPES } from '../src/lib/x-ads/grant.ts';
import { xRoute } from '../src/lib/x-ads/routes.ts';
import { changeXSource } from '../src/lib/x-ads/service.ts';
import { safeArgs } from '../src/lib/x-ads/tools.ts';
import { ADMIN, context, MEMBER, ORIGIN, post, SECOND_ADMIN, testEnv } from './helpers/app.ts';
import { createTestD1 } from './helpers/d1.ts';

const START = '/api/oauth/x/start';
const TOOLS = '/api/sources/x/tools';
const CALLBACK = ORIGIN + '/api/oauth/x/callback';
const schema = { properties: { account_id: {}, name: {}, entity_status: {}, campaign_id: {} } };

test('X catalog enforces draft, pause, account and unknown tool boundaries', () => {
  assert.equal(catalog.size, 101);
  for (const name of ['activate_campaign', 'activate_line_item', 'unknown', 'promote_post', 'get_new_tool']) {
    assert.equal(policy(name), 'blocked');
  }
  assert.equal(safeArgs('create_campaign', { entity_status: 'ACTIVE' }, schema, 'one'), null);
  assert.equal(safeArgs('get_pixel', { account_id: 'two' }, schema, 'one'), null);
  assert.equal(safeArgs('update_campaign', { campaign_id: 'id', entity_status: 'ACTIVE' }, schema, 'one'), null);
  assert.deepEqual(safeArgs('update_campaign', { campaign_id: 'id' }, schema, 'one'),
    { account_id: 'one', campaign_id: 'id', entity_status: 'PAUSED' });
  assert.deepEqual(safeArgs('create_campaign', { name: 'test' }, schema, 'one'), { account_id: 'one', name: 'test' });
});

function fixture() {
  const d1 = createTestD1();
  const env = testEnv(d1.db, { X_OAUTH_CLIENT_ID: 'native' });
  let now = Date.now();
  let tokens = 0;
  let challenge = '';
  let account = 'one';
  const actions: unknown[] = [];
  const fetcher: typeof fetch = async function (this: unknown, input, init) {
    assert.equal(this, undefined, 'Call fetch as a standalone function in Workers');
    const url = String(input);
    assert.equal(init?.redirect, 'manual');
    if (url === 'https://api.x.com/2/oauth2/token') {
      const fields = new URLSearchParams(String(init?.body));
      assert.equal(fields.get('client_id'), 'native');
      if (fields.has('code')) {
        assert.equal(await pkceChallenge(String(fields.get('code_verifier'))), challenge);
        assert.equal(fields.get('redirect_uri'), CALLBACK);
      } else {
        assert.equal(fields.get('refresh_token'), 'private-refresh-' + tokens);
      }
      tokens++;
      return Response.json({ token_type: 'bearer', expires_in: 3600, scope: SCOPES.join(' '),
        access_token: 'private-access-' + tokens, refresh_token: 'private-refresh-' + tokens });
    }
    const headers = new Headers(init?.headers);
    if (!tokens) assert.match(headers.get('Authorization') ?? '', /^OAuth /);
    else assert.equal(headers.get('Authorization'), 'Bearer private-access-' + tokens);
    if (url.startsWith('https://ads-api.x.com/12/accounts')) {
      return Response.json({ data: [{ id: account, name: 'Studio', timezone: 'Europe/Lisbon',
        deleted: false, approval_status: 'ACCEPTED' }], next_cursor: null });
    }
    assert.equal(url, 'https://ads-api.x.com/mcp');
    const { method, id, params } = JSON.parse(String(init?.body));
    if (method === 'initialize') return Response.json({ jsonrpc: '2.0', id, result: { protocolVersion: '2025-06-18' } },
      { headers: { 'Mcp-Session-Id': 'session' } });
    assert.equal(headers.get('Mcp-Session-Id'), 'session');
    if (method === 'notifications/initialized') return new Response(null, { status: 202 });
    if (method === 'tools/list') {
      const tools = ['create_web_event_tag', 'get_unknown', 'get_pixel', 'check_pixel_events', 'list_web_event_tags'].map(name => ({ name, inputSchema: schema }));
      return Response.json({ jsonrpc: '2.0', id, result: { tools } });
    }
    assert.equal(method, 'tools/call');
    actions.push(params);
    return new Response('data: ' + JSON.stringify({ jsonrpc: '2.0', id, result: { content: ['done'] } }) + '\n\n',
      { headers: { 'Content-Type': 'text/event-stream' } });
  };
  const ctx = (email = ADMIN) => context(env, email, fetcher, () => now);
  async function begin() {
    const response = await xRoute(post(START), ctx());
    assert.equal(response.status, 200);
    const cookie = String(response.headers.get('set-cookie')).split(';')[0]!;
    const query = new URL((await response.json<{ authorizationUrl: string }>()).authorizationUrl).searchParams;
    assert.equal(query.get('code_challenge_method'), 'S256');
    challenge = String(query.get('code_challenge'));
    return (value = cookie) => new Request(CALLBACK + '?code=fixture&state=' + query.get('state'), { headers: { Cookie: value } });
  }
  async function connect() {
    const callback = await begin();
    const response = await xRoute(callback(), ctx());
    assert.equal(response.headers.get('location'), '/sources/x?x=connected');
    const selected = await changeXSource(post('/api/sources/x/accounts', { body: { accountIds: ['one'] } }), ctx(), 'accounts');
    assert.equal(selected.status, 200);
  }
  return { d1, ctx, begin, connect, actions, tokens: () => tokens, advance: () => { now += 3600000; },
    replace: () => { account = 'two'; } };
}

test('PKCE is bound to the browser and admin, expires and cannot be replayed', async () => {
  const f = fixture();
  assert.equal((await xRoute(post(START, { origin: 'https://other.test' }), f.ctx())).status, 403);
  assert.equal((await xRoute(post(START), f.ctx(MEMBER))).status, 403);
  const callback = await f.begin();
  for (const res of [await xRoute(callback(''), f.ctx()), await xRoute(callback(), f.ctx(SECOND_ADMIN))]) {
    assert.equal(res.headers.get('location'), '/sources/x?x=expired');
  }
  assert.equal(f.tokens(), 0);
  await xRoute(callback(), f.ctx());
  await xRoute(callback(), f.ctx());
  const expired = await f.begin();
  f.advance();
  await xRoute(expired(), f.ctx());
  assert.equal(f.tokens(), 1);
  assert.doesNotMatch(JSON.stringify(f.d1.rows('connection')), /private-/);
});

test('X reconnect cannot drop a selected account', async () => {
  const f = fixture();
  await f.connect();
  const before = f.d1.rows('connection');
  f.replace();
  const callback = await f.begin();
  assert.equal((await xRoute(callback(), f.ctx())).headers.get('location'), '/sources/x?x=accounts');
  assert.deepEqual(f.d1.rows('connection'), before);
});

test('X tools require owner, current selection and confirmation, rotate on expiry and handle SSE', async () => {
  const f = fixture();
  await f.connect();
  const name = 'create_web_event_tag';
  const body = { account: 'one', name, args: { name: 'trial' } };
  const run = (input: unknown, email = ADMIN) => xRoute(post(TOOLS, { body: input }), f.ctx(email));
  assert.equal((await run({}, SECOND_ADMIN)).status, 403);
  assert.equal((await run({ ...body, name: 'activate_campaign' })).status, 400);
  assert.equal((await run(body)).status, 409);
  assert.equal((await run({ ...body, account: 'other', confirm: name })).status, 409);
  assert.equal(f.actions.length, 0);
  f.advance();
  const responses = await Promise.all([run({}), run({})]);
  assert.ok(responses.some(res => res.ok));
  assert.equal(f.tokens(), 2);
  assert.deepEqual(await (await run({ ...body, confirm: name })).json(), { content: ['done'] });
  assert.deepEqual(f.actions, [{ name, arguments: { name: 'trial', account_id: 'one' } }]);
});

test('migration replaces legacy signing in place and preserves the account identity', async () => {
  const f = fixture();
  const legacy = { consumerKey: 'fixture', consumerSecret: 'fixture', accessToken: 'fixture', accessTokenSecret: 'fixture' };
  const setup = await changeXSource(post('/api/sources/x/setup', { body: legacy }), f.ctx(), 'setup');
  assert.equal(setup.status, 200);
  const selected = await changeXSource(post('/api/sources/x/accounts', { body: { accountIds: ['one'] } }), f.ctx(), 'accounts');
  assert.equal(selected.status, 200);
  const before = f.d1.rows('connected_account')[0]!;
  assert.equal((await xRoute(post(TOOLS, { body: {} }), f.ctx())).status, 403);
  const callback = await f.begin();
  assert.equal((await xRoute(callback(), f.ctx())).headers.get('location'), '/sources/x?x=connected');
  const after = f.d1.rows('connected_account')[0]!;
  assert.equal(after.id, before.id);
  assert.equal(after.connection_id, before.connection_id);
  assert.equal(after.selected, 1);
  f.advance();
  const refreshed = await changeXSource(post('/api/sources/x/discover'), f.ctx(), 'discover');
  assert.equal(refreshed.status, 200);
  assert.equal(f.tokens(), 2);
  assert.doesNotMatch(await refreshed.text(), /private-/);
});

test('X callback accepts unchanged implicit scopes and rejects reduced permissions without leaking provider details', async () => {
  const grant = { access_token: 'fixture-access', refresh_token: 'fixture-refresh', token_type: 'bearer', expires_in: 7200 };
  const attempts = [
    { token: grant, status: 200, outcome: 'connected' },
    { token: { ...grant, scope: 'ads.read' }, status: 200, outcome: 'scopes' },
    { token: { ...grant, refresh_token: null }, status: 200, outcome: 'refresh' },
    { token: { error: 'invalid_grant', error_description: 'private' }, status: 400, outcome: 'code' },
    { token: { error: 'invalid_client' }, status: 401, outcome: 'client' },
    { token: { error: 'private' }, status: 429, outcome: 'limited' },
    { token: grant, status: 200, outcome: 'access' },
    { token: grant, status: 200, outcome: 'discovery' },
  ];
  for (const { token, status, outcome } of attempts) {
    const f = fixture();
    const callback = await f.begin();
    const result = await xRoute(callback(), { ...f.ctx(), fetcher: async (url, init) => {
      if (String(url).endsWith('/oauth2/token')) {
        assert.equal(typeof init?.body, 'string');
        return Response.json(token, { status });
      }
      if (outcome === 'access') return Response.json({ error: 'private' }, { status: 403 });
      if (outcome === 'discovery') return Response.json({ data: 'invalid' });
      return Response.json({ data: [], next_cursor: null });
    } });
    assert.equal(result.headers.get('location'), '/sources/x?x=' + outcome);
    assert.equal(f.d1.rows('connection').length, Number(outcome === 'connected'));
  }
});

test('MCP diagnostics accept only the delegated owner and current project X account', async () => {
  const f = fixture();
  await f.connect();
  const projectId = crypto.randomUUID();
  const { db, sqlite } = f.d1;
  const account = await db.prepare('SELECT id,workspace_id FROM connected_account WHERE customer_id=?')
    .bind('one').first<{ id: string; workspace_id: string }>();
  assert.ok(account);
  const workspaceId = account.workspace_id;
  sqlite.prepare('INSERT INTO project (id,workspace_id,name,created_at) VALUES (?,?,?,?)')
    .run(projectId, workspaceId, 'Demo', Date.now());
  sqlite.prepare('INSERT INTO project_account VALUES (?,?,?,?)').run(account.id, workspaceId, projectId, Date.now());
  const scope = { ...f.ctx(), db, projectId, workspaceId };
  const args = { account_id: 'one' };
  const settings = {ACCESS_TEAM_HOSTNAME:'mcp-test.cloudflareaccess.com', ACCESS_AUDIENCE:'app',
      ACCESS_REPORT_AUDIENCE:'a'.repeat(64), ACCESS_ALLOWED_EMAILS:ADMIN};
  const manage = (email: string, values: object) => {
    const current = f.ctx(email);
    return grants(post('/api/report-grants',{body:{project:projectId,...values}}),{...current,env:{...current.env,...settings}});
  };
  const delegate = (email: string) => {
    return manage(email, {action:'add',label:'Demo',mcp:true,diagnostics:true,
      client:'b'.repeat(32)+'.access',accounts:[account.id],expires:Date.now()+86400000});
  };
  assert.equal((await delegate(SECOND_ADMIN)).status,403);
  const added = await delegate(ADMIN);
  assert.equal(added.status,200);
  assert.doesNotMatch(await added.text(), /x_owner|private-/);
  assert.equal(f.d1.rows('report_grant')[0]?.x_owner,ADMIN);
  const original = f.d1.rows('report_grant')[0];
  const grantId=original.id;
  assert.equal(typeof grantId,'string');
  if(typeof grantId!=='string') throw new Error('Expected a persisted grant ID.');
  const extend = {action:'extend',id:original.id,expires:Date.now()+2*86400000};
  assert.equal((await manage(SECOND_ADMIN,extend)).status,403);
  assert.equal(f.d1.rows('report_grant')[0].expires,original.expires);
  assert.equal((await manage(ADMIN,extend)).status,200);
  assert.equal(f.d1.rows('report_grant')[0].expires,extend.expires);
  await assert.rejects(execute(scope, null, 'get_pixel', args,grantId));
  await assert.rejects(execute(scope, SECOND_ADMIN, 'get_pixel', args,grantId));
  await assert.rejects(execute(scope, ADMIN, 'get_pixel', {account_id:'two'},grantId));
  await assert.rejects(execute(scope, ADMIN, 'create_web_event_tag', args,grantId));
  await assert.rejects(execute(scope, ADMIN, 'get_pixel', {...args,project_id:crypto.randomUUID()},grantId));
  assert.equal(f.actions.length, 0);
  for (const name of ['get_pixel', 'check_pixel_events', 'list_web_event_tags']) {
    assert.deepEqual(await execute(scope, ADMIN, name, args,grantId), {account_id:'one',data:['done']});
  }
  const {publicKey, privateKey}=await generateKeyPair('RS256');
  const jwk={...await exportJWK(publicKey),kid:'k',alg:'RS256'};
  const issuer='https://'+settings.ACCESS_TEAM_HOSTNAME;
  const jwt=await new SignJWT({sub:'',type:'app',common_name:'b'.repeat(32)+'.access'})
    .setProtectedHeader({alg:'RS256',kid:'k'}).setIssuer(issuer).setAudience(settings.ACCESS_REPORT_AUDIENCE)
    .setIssuedAt().setExpirationTime('5m').sign(privateKey);
  const rpc = (method:string, overrides: Record<string,string>={}) => mcp(post(MCP_PATH,{
    body:{jsonrpc:'2.0',id:1,method,params:method==='tools/call'?{name:'get_pixel',arguments:args}:{}},
    headers:{'Cf-Access-Jwt-Assertion':jwt}
  }),{...scope.env,...settings,...overrides},async(input,init)=> {
    if(String(input)===issuer+'/cdn-cgi/access/certs')return Response.json({keys:[jwk]});
    const send=scope.fetcher;
    return send(input,init);
  });
  assert.equal((await (await rpc('tools/list')).json<{result:{tools:unknown[]}}>()).result.tools.length,8);
  assert.deepEqual((await (await rpc('tools/call')).json<{result:{structuredContent:unknown}}>()).result.structuredContent,
    {account_id:'one',data:['done']});
  for(const key of ['ACCESS_ALLOWED_EMAILS','OPENADS_ADMIN_EMAILS','X_OAUTH_CLIENT_ID']){
    const override = {[key]: SECOND_ADMIN};
    assert.equal((await (await rpc('tools/list',override)).json<{result:{tools:unknown[]}}>()).result.tools.length,5);
    assert.equal((await (await rpc('tools/call',override)).json<{error:{code:number}}>()).error.code,-32602);
  }
  sqlite.prepare('UPDATE connected_account SET stale_since=?').run(Date.now());
  await assert.rejects(execute(scope, ADMIN, 'get_pixel', args,grantId));
  assert.equal(f.actions.length, 4);
  assert.equal((await manage(SECOND_ADMIN,{action:'revoke',id:original.id})).status,200);
  assert.equal((await rpc('tools/list')).status,403);
});

test('private purchase delivery enforces owner, assignment and OAuth rotation', async () => {
  const f = fixture();
  await f.connect();
  const { db, sqlite } = f.d1;
  const project = crypto.randomUUID();
  const ctx = f.ctx();
  const env = { ...ctx.env, X_CAPI_PROJECT: project, X_CAPI_ACCOUNT: 'one',
    X_CAPI_PIXEL: 'pixel', X_CAPI_EVENT: 'paid', X_CAPI_MODE: 'send', X_CAPI_OWNER: ADMIN, ACCESS_ALLOWED_EMAILS: ADMIN };
  const payment = { project, account: 'one', pixel: 'pixel', event: 'paid',
    checkout: 'cs_live_example', emailHash: 'a'.repeat(64), cents: 4900, paidAt: Math.floor(ctx.now() / 1000) };
  const calls: Request[] = [];
  const send: typeof fetch = async (input, init) => {
    if (String(input).startsWith('https://api.x.com/')) {
      const { fetcher } = ctx;
      return fetcher(input, init);
    }
    calls.push(new Request(input, init));
    return Response.json({ data: { conversions_processed: calls.length === 1 ? 0 : 1 } });
  };
  const deliver = (input: unknown) => sendPurchase(env, input, send, ctx.now);
  assert.equal(await deliver(payment), false);
  sqlite.prepare('INSERT INTO project (id,workspace_id,name,created_at) SELECT ?,workspace_id,?,? FROM connected_account')
    .run(project, 'Demo', ctx.now());
  sqlite.prepare('INSERT INTO project_account SELECT id,workspace_id,?,? FROM connected_account').run(project, ctx.now());
  for (const change of [{ account: 'two' }, { project: 'other' }, { pixel: 'other' }, { event: 'bad' },
    { emailHash: 'someone@example.org' }, { checkout: 'cs_test_bad' }, { cents: 0 }, { paidAt: 1 }]) {
    assert.equal(await deliver({ ...payment, ...change }), false);
  }
  assert.equal(await sendPurchase({ ...env, X_CAPI_MODE: 'dry-run' }, payment, send, ctx.now), false);
  assert.equal(await sendPurchase({ ...env, ACCESS_ALLOWED_EMAILS: MEMBER }, payment, send, ctx.now), false);
  assert.equal(await sendPurchase({ ...env, X_CAPI_OWNER: SECOND_ADMIN, ACCESS_ALLOWED_EMAILS: SECOND_ADMIN }, payment, send, ctx.now), false);
  assert.equal(calls.length, 0);
  assert.equal(await deliver(payment), false);
  f.advance();
  assert.equal(await deliver(payment), true);
  assert.equal(calls.length, 2);
  const request = calls[1];
  assert.ok(request);
  assert.equal(request.url, 'https://ads-api.x.com/12/measurement/conversions/pixel');
  assert.equal(request.redirect, 'manual');
  assert.equal(request.headers.get('authorization'), 'Bearer private-access-2');
  assert.deepEqual(await request.json(), { conversions: [{ event_id: 'paid', conversion_id: payment.checkout,
    conversion_time: new Date(payment.paidAt * 1000).toISOString(), value: '49.00', price_currency: 'USD',
    identifiers: [{ hashed_email: payment.emailHash }] }] });
  await db.prepare('DELETE FROM project_account').run();
  assert.equal(await deliver(payment), false);
  assert.equal(calls.length, 2);
});
