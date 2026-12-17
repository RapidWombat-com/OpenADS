import { listWorkspaceAccounts } from './store.ts';
import { reportMode } from './access.ts';
import {
  apiError,
  json,
  methodNotAllowed,
  objectBody,
  readBody,
  rejectCrossOrigin,
  session,
  type AppContext,
} from './api.ts';
import { isRecordId } from './reporting.ts';
import { validClient, type Grant } from './grant-model.ts';

export async function grants(request: Request, ctx: AppContext) {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  const rejected = rejectCrossOrigin(request, ctx.env);
  if (rejected) return rejected;
  const current = await session(ctx);
  if (current instanceof Response) return current;
  if (current.membership?.role !== 'admin') return apiError('Ask a workspace admin to manage access.', 403);
  const {
    db,
    membership: { workspaceId },
  } = current;
  const body = objectBody(await readBody(request));
  if (!body || !isRecordId(body.project)) return apiError('Choose a project.', 400);
  const project = body.project;
  const mode = reportMode(ctx.env);
  const now = ctx.now();
  if (!(await db.prepare('SELECT id FROM project WHERE workspace_id=? AND id=?').bind(workspaceId, project).first()))
    return apiError('Refresh the project list.', 404);
  const { action, id, label, client, expires } = body;
  if (action === 'revoke') {
    if (!isRecordId(id)) return apiError('Choose a client.', 400);
    await db
      .prepare('UPDATE report_grant SET revoked=? WHERE id=? AND workspace_id=? AND project_id=? AND revoked IS NULL')
      .bind(now, id, workspaceId, project)
      .run();
  } else if (action === 'add' || action === 'extend') {
    if (mode !== 'enabled') return apiError('Configure the reporting audience first.', 409);
    if (
      typeof expires !== 'number' ||
      !Number.isSafeInteger(expires) ||
      expires <= now ||
      expires > now + 366 * 86400000
    )
      return apiError('Choose a future expiry within one year.', 400);
    if (action === 'add') {
      if (
        !validClient(client) ||
        typeof label !== 'string' ||
        !label.trim() ||
        label.length > 64 ||
        /[\x00-\x1f]/.test(label)
      )
        return apiError('Enter a client name and only the Client ID ending in .access.', 400);
      const accounts = (await listWorkspaceAccounts(db, workspaceId))
        .filter((a) => a.projectId === project && a.selected && a.eligible)
        .map((a) => a.id)
        .sort();
      if (
        !Array.isArray(body.accounts) ||
        !body.accounts.every(isRecordId) ||
        JSON.stringify(body.accounts.sort()) !== JSON.stringify(accounts)
      )
        return apiError('Accounts changed. Refresh Projects and review the accounts again.', 409);
      const result = await db
        .prepare(
          'INSERT INTO report_grant (id,workspace_id,project_id,client_id,label,expires) VALUES (?,?,?,?,?,?) ON CONFLICT(client_id) DO NOTHING',
        )
        .bind(crypto.randomUUID(), workspaceId, project, client, label.trim(), expires)
        .run();
      if (!result.meta.changes) return apiError('Client ID already used. Create a dedicated Cloudflare token.', 409);
    } else {
      if (!isRecordId(id)) return apiError('Choose a client.', 400);
      const result = await db
        .prepare(
          'UPDATE report_grant SET expires=? WHERE id=? AND workspace_id=? AND project_id=? AND revoked IS NULL AND expires>? AND expires<?',
        )
        .bind(expires, id, workspaceId, project, now, expires)
        .run();
      if (!result.meta.changes) return apiError('Choose a later expiry for an active client.', 409);
    }
  } else if (action !== 'list') return apiError('Select a supported action.', 400);
  const rows = await db
    .prepare(
      'SELECT id,label,substr(client_id,25,8) AS suffix,expires,revoked,last_request,last_complete,outcome,request_id FROM report_grant WHERE workspace_id=? AND project_id=? ORDER BY rowid DESC',
    )
    .bind(workspaceId, project)
    .all<Grant>();
  return json({ mode, grants: rows.results });
}
