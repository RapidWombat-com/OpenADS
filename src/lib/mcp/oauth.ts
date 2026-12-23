import { apiError, json, methodNotAllowed } from '../api.ts';
import { publicOrigin, type AppConfig } from '../config.ts';
import { importTokenKey, pkceChallenge, randomToken, sha256 } from '../crypto.ts';
import { codeHash, form, metadata, register, scope } from './registration.ts';
import { mcp } from './server.ts';
import type { AccessConfig } from '../access.ts';

const lifetime = 900;
const credential = /^[A-Za-z0-9_-]{43}$/;

async function exchange(request: Request, db: D1Database, origin: string) {
  const data = await form(request);
  const client = data?.get('client_id');
  if (!data || !client || data.has('client_secret') || request.headers.has('Authorization'))
    return json({ error: 'invalid_request' }, 400);
  if (data.get('resource') !== origin + '/mcp') return json({ error: 'invalid_target' }, 400);
  if (data.has('scope') && data.get('scope') !== scope) return json({ error: 'invalid_scope' }, 400);
  const type = data.get('grant_type');
  const invalid = () =>
    json({ error: 'invalid_grant', error_description: 'Reconnect OpenADS from your AI client.' }, 400);
  const binding = await sha256(JSON.stringify([origin, client]));
  let digest: string;
  if (type === 'authorization_code') {
    const code = data.get('code') ?? '';
    const verifier = data.get('code_verifier') ?? '';
    if (!credential.test(code) || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return invalid();
    digest = await codeHash(code, client, data.get('redirect_uri') ?? '', await pkceChallenge(verifier));
  } else if (type === 'refresh_token') {
    const token = data.get('refresh_token') ?? '';
    if (!credential.test(token)) return invalid();
    digest = await sha256(token);
  } else return json({ error: 'unsupported_grant_type' }, 400);
  const access = randomToken();
  const refresh = randomToken();
  const now = Date.now();
  const match = type === 'authorization_code' ? 'oauth_code=? AND code_deadline>?' : 'refresh_hash=?';
  const args = type === 'authorization_code' ? [digest, now] : [digest];
  const result = await db
    .prepare(
      `UPDATE report_grant SET oauth_code=NULL,code_deadline=NULL,access_hash=?,access_deadline=?,refresh_hash=?
    WHERE oauth_client=? AND revoked IS NULL AND expires>? AND mcp=1 AND ${match}`,
    )
    .bind(await sha256(access), now + lifetime * 1000, await sha256(refresh), binding, now, ...args)
    .run();
  if (!result.meta.changes) {
    if (type === 'refresh_token')
      await db
        .prepare(
          `UPDATE report_grant SET revoked=? WHERE oauth_client=? AND revoked IS NULL
      AND id=(SELECT grant_id FROM mcp_spent_refresh WHERE digest=?)`,
        )
        .bind(now, binding, digest)
        .run();
    return invalid();
  }
  return json({
    token_type: 'Bearer',
    access_token: access,
    refresh_token: refresh,
    expires_in: lifetime,
    scope,
  });
}

interface EdgeLimits {
  MCP_REQUESTS?: RateLimit;
  MCP_AUTH_REQUESTS?: RateLimit;
}

function network(address: string) {
  if (!address.includes(':')) return address;
  const host = new URL('http://[' + address + ']').hostname.slice(1, -1);
  const [prefix, suffix] = host.split('::');
  const left = prefix ? prefix.split(':') : [];
  const right = suffix ? suffix.split(':') : [];
  const zeros = Array(8 - left.length - right.length).fill('0');
  return [...left, ...zeros, ...right].slice(0, 4).join(':') + '::/64';
}

async function throttle(request: Request, limiter: RateLimit | undefined) {
  if (!limiter) return apiError('Configure the MCP rate limit bindings before connecting.', 503);
  const address = request.headers.get('CF-Connecting-IP');
  const key = address ? await sha256(network(address)) : 'unattributed';
  const { success } = await limiter.limit({ key });
  if (success) return null;
  const response = apiError('Too many requests. Retry in one minute.', 429);
  response.headers.set('Retry-After', '60');
  return response;
}

export async function oauth(request: Request, env: AppConfig & AccessConfig & EdgeLimits) {
  const url = new URL(request.url);
  const origin = publicOrigin(env.PUBLIC_ORIGIN);
  if (env.MCP_OAUTH !== 'enabled' || !origin || url.origin !== origin || url.search)
    return apiError('Check the OpenADS MCP URL and OAuth configuration.', 404);
  if (url.pathname === '/mcp') {
    const limited = await throttle(request, env.MCP_REQUESTS);
    return limited ?? mcp(request, env);
  }
  if (url.pathname.startsWith('/.well-known/'))
    return request.method === 'GET' ? metadata(url.pathname, origin) : methodNotAllowed('GET');
  if (request.method !== 'POST') return methodNotAllowed('POST');
  const limited = await throttle(request, env.MCP_AUTH_REQUESTS);
  if (limited) return limited;
  if (url.pathname === '/mcp/register') {
    const key = await importTokenKey(env.TOKEN_ENCRYPTION_KEY);
    if (key) return register(request, key, origin);
  }
  if (url.pathname === '/mcp/token' && env.DB) return exchange(request, env.DB, origin);
  return apiError('Check the database and token encryption key.', 503);
}
