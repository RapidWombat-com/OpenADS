import { adminEmails, type AppConfig } from '../config.ts';
import { importTokenKey } from '../crypto.ts';
import { getConnection } from '../store.ts';
import { decrypt } from '../x-ads/grant.ts';

export async function ownsX(env: AppConfig, db: D1Database, workspace: string, email: string) {
  if (!adminEmails(env)?.has(email) || !env.X_OAUTH_CLIENT_ID) return false;
  const connection = await getConnection(db, workspace, 'x_ads');
  if (!connection) return false;
  const key = await importTokenKey(env.TOKEN_ENCRYPTION_KEY);
  const grant = key && (await decrypt(key, connection));
  return Boolean(
    grant && 'version' in grant && grant.owner === email && grant.clientId === env.X_OAUTH_CLIENT_ID,
  );
}
