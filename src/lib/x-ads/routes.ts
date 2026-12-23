import { ADMIN_ONLY, apiError, json, methodNotAllowed, redirect, rejectCrossOrigin, session, type AppContext } from '../api.ts';
import { publicOrigin } from '../config.ts';
import { importTokenKey, pkceChallenge, randomToken, sha256 } from '../crypto.ts';
import { getConnection } from '../store.ts';
import { clientId, decrypt, exchange, SCOPES } from './grant.ts';
import { XConnectError, type XFailureCode } from './feedback.ts';
import { XAdsError } from './provider.ts';
import { tools } from './tools.ts';
import { persistX } from './service.ts';

const CALLBACK = '/api/oauth/x/callback';
const COOKIE = '__Host-openads-x';
const SETTINGS = '/sources/x';
export const xPaths = new Set([CALLBACK, '/api/oauth/x/start', '/api/sources/x/tools', '/api/oauth/x/status']);

function cookie(response: Response, value: string) {
  response.headers.set('Set-Cookie', COOKIE + '=' + value + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=' + (value ? 600 : 0));
  return response;
}

export async function xRoute(request: Request, ctx: AppContext) {
  const url = new URL(request.url);
  const path = url.pathname;
  if (!xPaths.has(path)) return apiError('Unknown X route.', 404);
  if (path === CALLBACK || path === '/api/oauth/x/status') {
    if (request.method !== 'GET') return methodNotAllowed('GET');
  } else {
    const rejected = rejectCrossOrigin(request, ctx.env);
    if (rejected) return rejected;
  }
  let stage: XFailureCode = 'storage';
  try {
    const current = await session(ctx);
    if (current instanceof Response) return current;
    if (current.membership?.role !== 'admin') return apiError(ADMIN_ONLY, 403);
    const { db, membership: { workspaceId } } = current;
    const origin = publicOrigin(ctx.env.PUBLIC_ORIGIN);
    const key = await importTokenKey(ctx.env.TOKEN_ENCRYPTION_KEY);
    if (!origin || !key || url.origin !== origin) return apiError('Check PUBLIC_ORIGIN and the encryption key.', 503);
    const id = clientId(ctx);
    const callback = origin + CALLBACK;
    const owner = ctx.identity.email;
    const connection = await getConnection(db, workspaceId, 'x_ads');
    if (path === '/api/oauth/x/status') {
      const grant = connection && await decrypt(key, connection);
      const oauth = grant && 'version' in grant ? grant : null;
      return json({ callback, configured: Boolean(id), connected: Boolean(oauth),
        canManage: oauth?.owner === owner && oauth.clientId === id });
    }
    if (!id) return apiError('Configure X_OAUTH_CLIENT_ID first.', 503);
    if (path === '/api/sources/x/tools') {
      return await tools(request, ctx, db, key, connection);
    }
    const revision = await sha256(connection?.ciphertext ?? '');
    const now = ctx.now();
    if (path !== CALLBACK) {
      const state = randomToken();
      const verifier = randomToken();
      const challenge = await pkceChallenge(verifier);
      await db.batch([
        db.prepare('DELETE FROM x_oauth_intent WHERE expires_at<=? OR (workspace_id=? AND email=?)')
          .bind(now, workspaceId, owner),
        db.prepare('INSERT INTO x_oauth_intent VALUES (?,?,?,?,?,?,?)')
          .bind(await sha256(state), challenge, workspaceId, owner, revision, id, now + 600000),
      ]);
      const query = new URLSearchParams({ response_type: 'code', client_id: id, redirect_uri: callback, state,
        scope: SCOPES.join(' '), code_challenge_method: 'S256', code_challenge: challenge });
      return cookie(json({ authorizationUrl: 'https://x.com/i/oauth2/authorize?' + query }), verifier);
    }
    const state = url.searchParams.get('state');
    const code = url.searchParams.get('code');
    const verifier = request.headers.get('Cookie')?.split(';').map(pair => pair.trim())
      .find(pair => pair.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);
    if (!state || !verifier || state.length > 128 || verifier.length > 128) return redirect(SETTINGS + '?x=expired');
    const consumed = await db.prepare('DELETE FROM x_oauth_intent WHERE state_hash=? AND challenge=? AND workspace_id=? AND email=? AND revision=? AND client_id=? AND expires_at>?')
      .bind(await sha256(state), await pkceChallenge(verifier), workspaceId, owner, revision, id, now).run();
    if (!consumed.meta.changes) return redirect(SETTINGS + '?x=expired');
    if (!code || code.length > 4096 || url.searchParams.has('error')) return cookie(redirect(SETTINGS + '?x=cancelled'), '');
    stage = 'exchange';
    const grant = await exchange(ctx, owner, { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: callback });
    stage = 'storage';
    const error = await persistX(ctx, db, workspaceId, key, connection, grant, true);
    return cookie(redirect(SETTINGS + (error ? '?x=accounts' : '?x=connected')), '');
  } catch (error) {
    if (path !== CALLBACK) return apiError('Check X Ads access and storage. Refresh before trying again.', 502);
    if (error instanceof XConnectError) stage = error.code;
    if (error instanceof XAdsError) {
      stage = error.kind === 'auth' ? 'access' : error.kind === 'rate_limit' ? 'limited' : 'discovery';
    }
    return cookie(redirect(SETTINGS + '?x=' + stage), '');
  }
}
