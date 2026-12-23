import { objectBody, type ReportContext } from '../api.ts';
import { configuredText } from '../config.ts';
import { grantContext, open, seal, type TokenKey } from '../crypto.ts';
import { XConnectError } from './feedback.ts';
import { discard, isRecord, readJson, successful } from '../providers/http.ts';
import type { ConnectionRow } from '../store.ts';
import type { XCredentials } from './oauth.ts';

export const SCOPES = ['ads.read', 'ads.write', 'offline.access', 'media'];

interface OAuthGrant {
  version: 2;
  owner: string;
  clientId: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

export type Grant = OAuthGrant | XCredentials;
export const auth = (grant: Grant) => 'version' in grant ? { bearer: grant.accessToken } : grant;
export const clientId = (ctx: ReportContext) => configuredText(ctx.env.X_OAUTH_CLIENT_ID, 512);

function valid(value: unknown): value is string {
  return typeof value === 'string' && configuredText(value, 2500) !== null;
}

export async function exchange(ctx: ReportContext, owner: string, fields: Record<string, string>): Promise<OAuthGrant> {
  const id = clientId(ctx);
  if (!id) throw new Error('Configure X_OAUTH_CLIENT_ID.');
  const signal = AbortSignal.timeout(10000);
  const { fetcher } = ctx;
  const response = await fetcher('https://api.x.com/2/oauth2/token', {
    method: 'POST', redirect: 'manual', signal,
    body: new URLSearchParams({ client_id: id, ...fields }).toString(),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  });
  if (!successful(response)) {
    if (response.status === 400 && response.body) {
      const problem = await readJson(response, 4096, signal);
      if (isRecord(problem)) {
        if (problem.error === 'invalid_client') throw new XConnectError('client');
        if (problem.error === 'invalid_grant') throw new XConnectError('code');
        if (problem.error === 'invalid_scope') throw new XConnectError('scopes');
      }
    }
    discard(response);
    if (response.status === 401) throw new XConnectError('client');
    if (response.status === 429) throw new XConnectError('limited');
    throw new XConnectError('exchange');
  }
  const value = await readJson(response, 16384, signal);
  if (!isRecord(value) || !valid(value.access_token)
    || typeof value.token_type !== 'string' || value.token_type.toLowerCase() !== 'bearer'
    || typeof value.expires_in !== 'number' || !Number.isSafeInteger(value.expires_in) || value.expires_in <= 60) {
    throw new XConnectError('response');
  }
  if (!valid(value.refresh_token)) throw new XConnectError('refresh');
  if (value.scope !== undefined) {
    const scopes = new Set(typeof value.scope === 'string' ? value.scope.trim().split(/\s+/) : []);
    if (!SCOPES.every(scope => scopes.has(scope))) throw new XConnectError('scopes');
  }
  return { version: 2, clientId: id, owner, accessToken: value.access_token, refreshToken: value.refresh_token,
    expiresAt: ctx.now() + value.expires_in * 1000 };
}

export async function decrypt(key: TokenKey, connection: ConnectionRow): Promise<Grant | null> {
  try {
    const value: unknown = JSON.parse(await open(key, connection, grantContext(connection.workspaceId, connection.id)));
    if (isRecord(value) && value.version === 2 && valid(value.accessToken) && valid(value.refreshToken)
      && valid(value.owner) && valid(value.clientId) && Number.isSafeInteger(value.expiresAt)) {
      return { version: 2, accessToken: value.accessToken, refreshToken: value.refreshToken,
        owner: value.owner, clientId: value.clientId, expiresAt: Number(value.expiresAt) };
    }
    return parseCredentials(value);
  } catch {
    return null;
  }
}

export async function loadGrant(ctx: ReportContext, db: D1Database, key: TokenKey, connection: ConnectionRow) {
  const grant = await decrypt(key, connection);
  if (!grant) return null;
  if (!('version' in grant)) return { grant, connection };
  if (grant.clientId !== clientId(ctx)) return null;
  if (grant.expiresAt > ctx.now() + 60000) return { grant, connection };
  const lease = ctx.now() + 30000;
  const where = "WHERE id=? AND workspace_id=? AND provider='x_ads' AND refresh_token_ciphertext=?";
  const revision = [connection.id, connection.workspaceId, connection.ciphertext];
  const lock = await db.prepare('UPDATE connection SET x_refresh_until=? ' + where + ' AND x_refresh_until<=?')
    .bind(lease, ...revision, ctx.now()).run();
  if (!lock.meta.changes) return null;
  try {
    const fresh = await exchange(ctx, grant.owner, { grant_type: 'refresh_token', refresh_token: grant.refreshToken });
    const sealed = await seal(key, JSON.stringify(fresh), grantContext(connection.workspaceId, connection.id));
    const result = await db.prepare('UPDATE connection SET refresh_token_ciphertext=?, token_key_id=?, x_refresh_until=0 '
      + where + ' AND x_refresh_until=?').bind(sealed.ciphertext, sealed.keyId, ...revision, lease).run();
    return result.meta.changes ? { grant: fresh, connection: { ...connection, ...sealed } } : null;
  } catch {
    await db.prepare('UPDATE connection SET x_refresh_until=0 ' + where + ' AND x_refresh_until=?')
      .bind(...revision, lease).run();
    return null;
  }
}

const CREDENTIAL_FIELDS = ['consumerKey', 'consumerSecret', 'accessToken', 'accessTokenSecret'] as const;

export function parseCredentials(value: unknown): XCredentials | null {
  const body = objectBody(value);
  if (!body || Object.keys(body).length !== CREDENTIAL_FIELDS.length) return null;
  const [consumerKey, consumerSecret, accessToken, accessTokenSecret] = CREDENTIAL_FIELDS.map(field => body[field]);
  const credential = (token: unknown): token is string => typeof token === 'string' && /^[\x21-\x7e]{1,512}$/.test(token);
  return credential(consumerKey) && credential(consumerSecret) && credential(accessToken) && credential(accessTokenSecret)
    ? { consumerKey, consumerSecret, accessToken, accessTokenSecret } : null;
}
