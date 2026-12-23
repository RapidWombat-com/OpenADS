import { ownsX } from './mcp/owner.ts';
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
  if (
    !(await db
      .prepare('SELECT id FROM project WHERE workspace_id=? AND id=?')
      .bind(workspaceId, project)
      .first())
  )
    return apiError('Refresh the project list.', 404);
  const { action, id, label, client, expires } = body;
  const email = ctx.identity.email;
  const canDelegate = await ownsX(ctx.env, db, workspaceId, email);
  const denied = () =>
    apiError('Ask the original X owner to renew diagnostics while their OAuth connection is active.', 403);
  if (action === 'remove_project') {
    if (!isRecordId(id)) return apiError('Choose a connection.', 400);
    const [, changed] = await db.batch([
      db
        .prepare(
          `INSERT OR IGNORE INTO mcp_project(workspace_id,grant_id,project_id)
        SELECT s.workspace_id,s.grant_id,s.project_id FROM report_scope s
        JOIN report_grant g ON g.id=s.grant_id
        WHERE g.id=? AND g.workspace_id=? AND g.oauth_admin IS NOT NULL AND g.revoked IS NULL AND s.project_id<>?
        AND EXISTS(SELECT 1 FROM report_scope WHERE grant_id=g.id AND project_id=?)`,
        )
        .bind(id, workspaceId, project, project),
      db
        .prepare(
          `UPDATE report_grant SET all_projects=0, project_id=(
        SELECT min(project_id) FROM report_scope WHERE grant_id=? AND project_id<>?)
        WHERE id=? AND workspace_id=? AND oauth_admin IS NOT NULL AND revoked IS NULL
        AND EXISTS(SELECT 1 FROM report_scope WHERE grant_id=? AND project_id=?)
        AND EXISTS(SELECT 1 FROM report_scope WHERE grant_id=? AND project_id<>?)`,
        )
        .bind(id, project, id, workspaceId, id, project, id, project),
      db
        .prepare(
          `DELETE FROM mcp_project WHERE workspace_id=? AND grant_id=? AND project_id=?
        AND EXISTS(SELECT 1 FROM report_grant WHERE id=? AND project_id<>? AND revoked IS NULL AND oauth_admin IS NOT NULL)`,
        )
        .bind(workspaceId, id, project, id, project),
    ]);
    if (!changed.meta.changes) return apiError('Refresh projects or revoke the last project.', 409);
  } else if (action === 'revoke') {
    if (!isRecordId(id)) return apiError('Choose a client.', 400);
    await db
      .prepare(
        'UPDATE report_grant SET revoked=? WHERE id=? AND workspace_id=? AND id IN (SELECT grant_id FROM report_scope WHERE project_id=?) AND revoked IS NULL',
      )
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
      const mcp = body.mcp === true;
      if (body.diagnostics === true && (!mcp || !canDelegate)) return denied();
      const owner = body.diagnostics === true ? email : null;
      const result = await db
        .prepare(
          'INSERT INTO report_grant (id,workspace_id,project_id,client_id,label,expires,mcp,x_owner) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(client_id) DO NOTHING',
        )
        .bind(crypto.randomUUID(), workspaceId, project, client, label.trim(), expires, Number(mcp), owner)
        .run();
      if (!result.meta.changes)
        return apiError('Client ID already used. Create a dedicated Cloudflare token.', 409);
    } else {
      if (!isRecordId(id)) return apiError('Choose a client.', 400);
      const target = await db
        .prepare('SELECT x_owner FROM report_grant WHERE id=? AND workspace_id=? AND project_id=?')
        .bind(id, workspaceId, project)
        .first<{ x_owner: string | null }>();
      if (target?.x_owner != null && (!canDelegate || target.x_owner !== email)) return denied();
      const result = await db
        .prepare(
          'UPDATE report_grant SET expires=? WHERE id=? AND workspace_id=? AND project_id=? AND revoked IS NULL AND expires>? AND expires<? AND oauth_admin IS NULL AND (x_owner IS NULL OR x_owner=?)',
        )
        .bind(expires, id, workspaceId, project, now, expires, canDelegate ? email : null)
        .run();
      if (!result.meta.changes) return apiError('Choose a later expiry for an active client.', 409);
    }
  } else if (action !== 'list') return apiError('Select a supported action.', 400);
  const rows = await db
    .prepare(
      `SELECT id,label,mcp,all_projects,
        (SELECT group_concat(p.name, ', ') FROM report_scope s JOIN project p ON p.workspace_id=s.workspace_id AND p.id=s.project_id WHERE s.grant_id=report_grant.id) AS project_names,
        (SELECT count(*) FROM report_scope s WHERE s.grant_id=report_grant.id) AS project_count,
        oauth_admin IS NOT NULL AS oauth,oauth_code IS NOT NULL AS pending,x_owner IS NOT NULL AS diagnostics, (x_owner IS NULL OR x_owner IS ?) AS renewable,substr(client_id,25,8) AS suffix,expires,revoked,last_request,last_complete,outcome,request_id FROM report_grant WHERE workspace_id=? AND id IN (SELECT grant_id FROM report_scope WHERE project_id=?) ORDER BY rowid DESC`,
    )
    .bind(canDelegate ? email : null, workspaceId, project)
    .all<Grant>();
  return json({ mode, oauthEnabled: ctx.env.MCP_OAUTH === 'enabled', canDelegate, grants: rows.results });
}
