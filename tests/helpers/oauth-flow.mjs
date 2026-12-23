import assert from 'node:assert/strict';
import { pkceChallenge, randomToken } from '../../src/lib/crypto.ts';

export async function oauthFlow({
  worker,
  context,
  full,
  request,
  postRequest,
  project,
  memberAssertion,
  manage,
}) {
  const edge = (success) => ({ limit: async () => ({ success }) });
  const env = { ...full, MCP_OAUTH: 'enabled', MCP_REQUESTS: edge(true), MCP_AUTH_REQUESTS: edge(true) };
  const origin = env.PUBLIC_ORIGIN;
  const resource = origin + '/mcp';
  const send = (req) => worker.fetch(req, env, context);
  const external = (path, body) =>
    send(
      new Request(
        origin + path,
        body
          ? {
              method: 'POST',
              body,
              headers: {
                'Content-Type':
                  typeof body === 'string' ? 'application/json' : 'application/x-www-form-urlencoded',
              },
            }
          : {},
      ),
    );
  assert.equal((await worker.fetch(new Request(resource), full, context)).status, 404);
  for (const path of ['/mcp', '/mcp/register', '/mcp/token']) {
    const attempt = (bindings) =>
      worker.fetch(
        new Request(origin + path, { method: 'POST' }),
        { ...full, MCP_OAUTH: 'enabled', ...bindings },
        context,
      );
    assert.equal((await attempt({})).status, 503);
    const limited = await attempt({ MCP_REQUESTS: edge(false), MCP_AUTH_REQUESTS: edge(false) });
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get('Retry-After'), '60');
  }
  for (const path of [
    '/mcp/',
    '/mcp/other',
    '/mcp/token/extra',
    '/.well-known/oauth-protected-resource/other',
  ]) {
    assert.equal((await external(path)).status, 401);
  }
  const counters = new Set();
  const blocked = {
    ...env,
    DB: {
      prepare() {
        throw new Error('D1 must not run before throttling');
      },
    },
    MCP_REQUESTS: {
      limit: async ({ key }) => {
        counters.add(key);
        return { success: false };
      },
    },
  };
  for (const address of ['2001:db8::1', '2001:db8:0:0:1::2', '2001:db8:0:1::1']) {
    const response = await worker.fetch(
      new Request(resource, {
        method: 'POST',
        headers: { 'CF-Connecting-IP': address, Authorization: 'Bearer ' + randomToken() },
      }),
      blocked,
      context,
    );
    assert.equal(response.status, 429);
  }
  assert.equal(counters.size, 2);
  const denial = await external('/mcp');
  assert.equal(denial.status, 401);
  assert.match(denial.headers.get('WWW-Authenticate'), /oauth-protected-resource\/mcp/);
  assert.equal(
    (await (await external('/.well-known/oauth-protected-resource/mcp')).json()).resource,
    resource,
  );
  const metadata = await (await external('/.well-known/oauth-authorization-server')).json();
  assert.deepEqual(metadata.code_challenge_methods_supported, ['S256']);
  const register = (uri) =>
    external('/mcp/register', JSON.stringify({ redirect_uris: [uri], token_endpoint_auth_method: 'none' }));
  assert.equal((await register('http://evil.example/callback')).status, 400);
  const redirect_uri = 'http://127.0.0.1:8080/callback';
  const { client_id } = await (await register(redirect_uri)).json();
  const verifier = randomToken();
  const params = new URLSearchParams({
    resource,
    client_id,
    redirect_uri,
    response_type: 'code',
    code_challenge: await pkceChallenge(verifier),
    code_challenge_method: 'S256',
    state: 'test',
  });
  const path = '/authorize/mcp?' + params;
  assert.equal((await external(path)).status, 401);
  assert.equal((await send(request(path, { 'Cf-Access-Jwt-Assertion': memberAssertion }))).status, 403);
  assert.equal((await send(request(path + '&state=again'))).status, 400);
  assert.equal((await send(request(path.replace('8080', '8081')))).status, 400);
  const token = (values) => external('/mcp/token', new URLSearchParams({ resource, client_id, ...values }));
  const connect = async (ids = [project], future = false) => {
    const page = await send(request(path));
    assert.equal(page.status, 200);
    const proof = /name="proof" value="([^"]+)"/.exec(await page.text())?.[1];
    assert.ok(proof);
    const selection = Object.fromEntries(ids.map((id) => ['project.' + id, 'yes']));
    if (future) selection.future = 'yes';
    const approve = (extra = {}, Origin = origin) =>
      send(
        request(
          path,
          { Origin, 'Content-Type': 'application/x-www-form-urlencoded' },
          { method: 'POST', body: new URLSearchParams({ ...selection, proof, ...extra }) },
        ),
      );
    assert.equal((await approve({}, 'https://evil.example')).status, 403);
    assert.equal((await approve({ diagnostics: 'yes' })).status, 403);
    assert.equal((await approve({ project: 'unknown' })).status, 403);
    assert.equal((await approve({ 'project.unknown': 'yes' })).status, 403);
    assert.equal((await approve({ ['project.' + ids[0]]: 'no' })).status, 403);
    const result = await approve();
    assert.equal(result.status, 200);
    assert.equal((await approve()).status, 409);
    const callback = new URL((await result.json()).location);
    assert.equal(callback.searchParams.get('state'), 'test');
    const data = {
      grant_type: 'authorization_code',
      code: callback.searchParams.get('code'),
      code_verifier: verifier,
      redirect_uri,
    };
    assert.equal((await token({ ...data, code_verifier: randomToken() })).status, 400);
    assert.equal((await token({ ...data, resource: origin })).status, 400);
    const response = await token(data);
    assert.equal(response.status, 200);
    assert.equal((await token(data)).status, 400);
    return response.json();
  };
  const rpc = (access, name = 'list_projects', args = {}) =>
    send(
      new Request(resource, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + access, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name, arguments: args },
        }),
      }),
    );
  const first = await connect();
  const result = await rpc(first.access_token);
  assert.equal(result.status, 200);
  assert.ok((await result.text()).includes(project));
  assert.equal((await send(postRequest('/api/v1/projects/mcp', { body: {} }))).status, 401);
  const refresh = { grant_type: 'refresh_token', refresh_token: first.refresh_token };
  const next = await (await token(refresh)).json();
  assert.equal((await rpc(first.access_token)).status, 401);
  assert.equal((await rpc(next.access_token)).status, 200);
  assert.equal((await token(refresh)).status, 400);
  assert.equal((await rpc(next.access_token)).status, 401);
  const final = await connect();
  const grant = (await (await manage('list')).json()).grants.find((g) => g.oauth && !g.revoked);
  assert.ok(grant);
  assert.equal((await manage('revoke', { id: grant.id })).status, 200);
  assert.equal((await rpc(final.access_token)).status, 401);
  assert.equal((await token({ ...refresh, refresh_token: final.refresh_token })).status, 400);

  const create = async (name) =>
    (await (await send(postRequest('/api/projects/create', { body: { name } }))).json()).project.id;
  const remove = async (projectId) =>
    assert.equal((await send(postRequest('/api/projects/delete', { body: { projectId } }))).status, 200);
  const second = await create('A second');
  const third = await create('Third');
  const list = async (access) =>
    (await (await rpc(access)).json()).result.structuredContent.projects.map((p) => p.id).sort();
  const fixed = await connect([project, second]);
  const all = await connect([project, second, third], true);
  const fourth = await create('Fourth');
  assert.deepEqual(await list(fixed.access_token), [project, second].sort());
  assert.deepEqual(await list(all.access_token), [project, second, third, fourth].sort());
  const overview = async (project_id) =>
    (
      await (
        await rpc(fixed.access_token, 'get_overview', { start: '2026-11-13', end: '2026-11-19', project_id })
      ).json()
    ).result;
  for (const id of [undefined, third, 'unassigned', null]) assert.equal((await overview(id)).isError, true);
  for (const id of [project, second]) assert.equal((await overview(id)).structuredContent.project, id);
  const records = (await (await manage('list', { project: second })).json()).grants.filter(
    (g) => g.oauth && !g.revoked,
  );
  assert.equal(records.length, 2);
  const wide = records.find((g) => g.all_projects);
  assert.equal(wide.project_count, 4);
  assert.equal((await manage('remove_project', { id: wide.id, project: third })).status, 200);
  const fifth = await create('Fifth');
  assert.deepEqual(await list(all.access_token), [project, second, fourth].sort());
  assert.equal((await manage('revoke', { id: wide.id, project: fourth })).status, 200);
  assert.equal((await rpc(all.access_token)).status, 401);
  const change = await connect([project, second, third]);
  const entries = (await (await manage('list', { project: second })).json()).grants;
  const shared = entries.find((g) => g.oauth && !g.revoked && g.project_count === 3);
  const limit = (project) => manage('remove_project', { id: shared.id, project });
  assert.equal((await limit(fourth)).status, 409);
  assert.equal((await limit(second)).status, 200);
  assert.deepEqual(await list(change.access_token), [project, third].sort());
  assert.equal((await limit(project)).status, 200);
  assert.equal((await limit(third)).status, 409);
  assert.deepEqual(await list(change.access_token), [third]);
  await remove(second);
  assert.deepEqual(await list(fixed.access_token), [project]);
  assert.equal((await overview(second)).isError, true);
  const rotated = await (await token({ ...refresh, refresh_token: fixed.refresh_token })).json();
  assert.deepEqual(await list(rotated.access_token), [project]);
  assert.equal((await manage('revoke', { id: records.find((g) => !g.all_projects).id })).status, 200);
  for (const id of [third, fourth, fifth]) await remove(id);
}
