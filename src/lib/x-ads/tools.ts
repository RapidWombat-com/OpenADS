import { apiError, json, objectBody, readBody, type AppContext } from '../api.ts';
import type { TokenKey } from '../crypto.ts';
import { listSelectedAccounts, type ConnectionRow } from '../store.ts';
import { policy } from './catalog.ts';
import { decrypt, loadGrant } from './grant.ts';
import { xMcp } from './mcp.ts';
import { isXId } from './provider.ts';

export function safeArgs(name: string, args: Record<string, unknown>, schema: Record<string, unknown>, account: string) {
  const properties = objectBody(schema.properties) ?? {};
  const mode = policy(name);
  if (mode === 'blocked' || Object.keys(args).some(key => !Object.hasOwn(properties, key)
    || /account.?id|^(__proto__|constructor|prototype)$/i.test(key))) return null;
  const scoped = Object.hasOwn(properties, 'account_id');
  if (mode === 'pause') {
    const field = name === 'update_campaign' ? 'campaign_id' : 'line_item_id';
    if (!scoped || Object.keys(args).length !== 1 || !isXId(args[field])) return null;
    return { account_id: account, [field]: args[field], entity_status: 'PAUSED' };
  }
  if (mode === 'draft' && (!scoped || Object.keys(args).some(key => /status|active|activate|enabled/i.test(key)))) return null;
  if (!scoped && mode !== 'read' && !['upload_ad_image', 'initialize_ad_video_upload',
    'append_media_upload', 'finalize_media_upload', 'submit_mcp_feedback'].includes(name)) return null;
  return scoped ? { ...args, account_id: account } : args;
}

export async function tools(request: Request, ctx: AppContext, db: D1Database, key: TokenKey, connection: ConnectionRow | null) {
  const body = objectBody(await readBody(request, 8000000));
  const name = body?.name;
  if (!body || (name !== undefined && (typeof name !== 'string' || policy(name) === 'blocked'))) {
    return apiError('Select an allowed X tool. Activation is disabled.', 400);
  }
  const grant = connection && await decrypt(key, connection);
  if (!connection || !grant || !('version' in grant) || grant.owner !== ctx.identity.email) {
    return apiError('Only the admin who connected X via OAuth 2.0 can use X tools.', 403);
  }
  const account = body.account;
  if (typeof name === 'string') {
    if (!isXId(account) || !(await listSelectedAccounts(db, connection.workspaceId, connection.id))
      .some(row => row.eligible && row.staleSince === null && row.customerId === account)) {
      return apiError('Choose a selected, current X account.', 409);
    }
    if (policy(name) !== 'read' && body.confirm !== name) return apiError('Review and confirm this X change.', 409);
  }
  const saved = await loadGrant(ctx, db, key, connection);
  if (!saved || !('version' in saved.grant)) return apiError('Refresh and retry, or reconnect X Ads.', 409);
  const mcp = await xMcp(ctx.fetcher, saved.grant.accessToken);
  if (typeof name !== 'string') return json({ tools: [...mcp.tools.values()] });
  const tool = mcp.tools.get(name);
  const args = objectBody(body.args);
  const input = args && tool && isXId(account) && safeArgs(name, args, tool.inputSchema, account);
  if (!input) return apiError('Check the input schema. Omit account_id and status fields.', 400);
  const result = await mcp.call(name, input);
  return json({ content: result.structuredContent ?? result.content });
}
