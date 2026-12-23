import { apiError, json, objectBody } from '../api.ts';
import { open, seal, sha256, type TokenKey } from '../crypto.ts';
import { readJson, readPayload } from '../providers/http.ts';

export const authorizePath = '/authorize/mcp';
export const resourceMetadata = '/.well-known/oauth-protected-resource/mcp';
const issuerMetadata = '/.well-known/oauth-authorization-server';
export const publicPaths = new Set([
  '/mcp',
  '/mcp/token',
  '/mcp/register',
  resourceMetadata,
  issuerMetadata,
  '/.well-known/oauth-protected-resource',
]);
export const scope = 'reports.read';
const flows = ['authorization_code', 'refresh_token'];

export function metadata(path: string, origin: string) {
  const scopes_supported = [scope];
  if (path !== issuerMetadata)
    return json({
      resource: origin + '/mcp',
      authorization_servers: [origin],
      scopes_supported,
      bearer_methods_supported: ['header'],
    });
  return json({
    issuer: origin,
    authorization_endpoint: origin + authorizePath,
    registration_endpoint: origin + '/mcp/register',
    token_endpoint: origin + '/mcp/token',
    response_types_supported: ['code'],
    grant_types_supported: flows,
    token_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
    scopes_supported,
  });
}

function callback(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 512 || /[\s\\#]/.test(value) || !URL.canParse(value))
    return false;
  const url = new URL(value);
  return (
    !url.username &&
    !url.password &&
    !['code', 'state', 'error', 'iss'].some((k) => url.searchParams.has(k)) &&
    (url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
  );
}

export async function register(request: Request, key: TokenKey, origin: string) {
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('Content-Type') ?? ''))
    return json({ error: 'invalid_client_metadata' }, 400);
  const body = objectBody(await readJson(new Response(request.body), 8192, request.signal).catch(() => null));
  const redirects = body?.redirect_uris;
  if (!Array.isArray(redirects) || !redirects.length || redirects.length > 4 || !redirects.every(callback))
    return json({ error: 'invalid_redirect_uri' }, 400);
  if (body?.token_endpoint_auth_method !== undefined && body.token_endpoint_auth_method !== 'none')
    return json(
      {
        error: 'invalid_client_metadata',
        error_description: 'Register a public client using PKCE and token_endpoint_auth_method none.',
      },
      400,
    );
  const registration = await seal(key, JSON.stringify(redirects), 'mcp-registration:' + origin);
  return json(
    {
      client_id: registration.ciphertext,
      redirect_uris: redirects,
      token_endpoint_auth_method: 'none',
      response_types: ['code'],
      grant_types: flows,
      scope,
    },
    201,
  );
}

export async function registered(key: TokenKey, origin: string, client: string, uri: string) {
  if (!client || client.length > 4096 || !callback(uri)) return false;
  try {
    const redirects: unknown = JSON.parse(
      await open(key, { keyId: key.id, ciphertext: client }, 'mcp-registration:' + origin),
    );
    return Array.isArray(redirects) && redirects.includes(uri);
  } catch {
    return false;
  }
}

export function unique(params: URLSearchParams) {
  return new Set(params.keys()).size === params.size;
}

export async function form(request: Request) {
  if (!/^application\/x-www-form-urlencoded(?:;|$)/i.test(request.headers.get('Content-Type') ?? ''))
    return null;
  const data = await readPayload(
    new Response(request.body),
    16384,
    (text) => new URLSearchParams(text),
    request.signal,
  ).catch(() => null);
  return data instanceof URLSearchParams && unique(data) ? data : null;
}

export function codeHash(code: string, client: string, redirect: string, challenge: string) {
  return sha256(JSON.stringify([code, client, redirect, challenge]));
}

export function challenge(origin: string) {
  const result = apiError('Connect this MCP server with OAuth and try again.', 401);
  result.headers.set(
    'WWW-Authenticate',
    `Bearer resource_metadata="${origin}${resourceMetadata}", scope="${scope}"`,
  );
  return result;
}
