import { objectBody, type ReportContext } from '../api.ts';
import { reportSources } from '../app-report.ts';
import { importTokenKey, sha256 } from '../crypto.ts';
import { isPlatform, PLATFORMS, type CampaignRow } from '../providers/types.ts';
import { reportCampaigns, ReportInputError, sharedCampaign } from '../reporting.ts';
import { getConnection } from '../store.ts';
import { loadGrant } from '../x-ads/grant.ts';
import { xMcp } from '../x-ads/mcp.ts';
import { isXId } from '../x-ads/provider.ts';

type Scope = Extract<ReportContext, { projectId: string }>;
const date = {
  type: 'string',
  format: 'date',
  description: 'Inclusive YYYY-MM-DD in each account timezone, up to 93 days ending by today UTC',
};
const range = { start: date, end: date };
const filtered = { ...range, platform: { type: 'string', enum: PLATFORMS } };
const account = { account_id: { type: 'string', description: 'X account ID from list_projects' } };

function tool(
  name: string,
  description: string,
  properties: Record<string, unknown>,
  required = Object.keys(properties),
) {
  return {
    name,
    description,
    inputSchema: {
      type: 'object',
      properties:
        name === 'list_projects'
          ? properties
          : {
              project_id: {
                type: 'string',
                description: 'Use an ID from list_projects. Required when more than one project is shared.',
              },
              ...properties,
            },
      required,
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  };
}

const reporting = [
  tool(
    'list_projects',
    'List shared projects and their IDs. Includes eligible X account IDs when diagnostics are authorized.',
    {},
  ),
  tool(
    'get_overview',
    'Live project totals by currency. Conversions reflect each platform’s own definition.',
    filtered,
    Object.keys(range),
  ),
  tool(
    'compare_platforms',
    'Compare impressions, clicks, spend and reported conversions by platform.',
    range,
  ),
  tool(
    'get_source_health',
    'Check live reporting availability and account errors for this date range.',
    filtered,
    Object.keys(range),
  ),
  tool(
    'list_campaigns',
    'Each page reloads live reports. Pass next_cursor as cursor with unchanged filters until null. Restart if campaigns change.',
    { ...filtered, cursor: { type: 'string', maxLength: 64 } },
    Object.keys(range),
  ),
];
const diagnostics = [
  tool('get_pixel', 'Read the X pixel for a project account.', account),
  tool('check_pixel_events', 'Check X pixel event activity for a project account.', account),
  tool('list_web_event_tags', 'Inspect web conversion event definitions for a project account.', account),
];

export const toolsFor = (owner: string | null) => (owner ? [...reporting, ...diagnostics] : reporting);

type GrantContext = Omit<Scope, 'projectId'>;

async function sharedProjects(ctx: GrantContext, grantId: string, diagnostics: boolean) {
  const { results } = await ctx.db
    .prepare(
      `SELECT p.id,p.name,
    CASE WHEN ? THEN (SELECT json_group_array(a.customer_id)
      FROM connected_account a JOIN connection c ON c.id=a.connection_id AND c.workspace_id=a.workspace_id
      JOIN project_account pa ON pa.connected_account_id=a.id AND pa.workspace_id=a.workspace_id
      WHERE pa.workspace_id=p.workspace_id AND pa.project_id=p.id AND c.provider='x_ads'
      AND a.selected=1 AND a.eligible=1 AND a.stale_since IS NULL) END AS accounts
    FROM report_scope s JOIN project p ON p.workspace_id=s.workspace_id AND p.id=s.project_id
    WHERE s.workspace_id=? AND s.grant_id=? ORDER BY p.name,p.id`,
    )
    .bind(Number(diagnostics), ctx.workspaceId, grantId)
    .all<{ id: string; name: string; accounts: string | null }>();
  return results.map(({ id, name, accounts }) => ({
    id,
    name,
    ...(accounts ? { x_accounts: JSON.parse(accounts) } : {}),
  }));
}

async function assigned(ctx: Scope, id: string, connection: string) {
  return ctx.db
    .prepare(
      `SELECT 1 FROM connected_account a
    JOIN project_account p ON p.connected_account_id=a.id AND p.workspace_id=a.workspace_id
    WHERE a.workspace_id=? AND p.project_id=? AND a.connection_id=? AND a.customer_id=?
    AND a.selected=1 AND a.eligible=1 AND a.stale_since IS NULL`,
    )
    .bind(ctx.workspaceId, ctx.projectId, connection, id)
    .first();
}

export class ToolError extends Error {}

async function diagnose(ctx: Scope, owner: string, name: string, id: unknown) {
  const key = await importTokenKey(ctx.env.TOKEN_ENCRYPTION_KEY);
  const connection = await getConnection(ctx.db, ctx.workspaceId, 'x_ads');
  if (!key || !connection || !isXId(id) || !(await assigned(ctx, id, connection.id)))
    throw new ToolError('Select a current X account from list_projects.');
  const saved = await loadGrant(ctx, ctx.db, key, connection);
  if (!saved || !('version' in saved.grant) || saved.grant.owner !== owner)
    throw new ToolError('Ask the X connection owner to verify OAuth and renew diagnostic access.');
  const upstream = await xMcp(ctx.fetcher, saved.grant.accessToken);
  const schema = upstream.tools.get(name)?.inputSchema;
  const properties = objectBody(schema?.properties);
  if (
    !properties ||
    !Object.hasOwn(properties, 'account_id') ||
    (Array.isArray(schema?.required) && schema.required.some((field) => field !== 'account_id'))
  )
    throw new ToolError(
      'This X tool needs additional inputs or lacks account scope. Check its schema in Sources.',
    );
  const result = await upstream.call(name, { account_id: id });
  return { account_id: id, data: result.structuredContent ?? result.content };
}

const pageSize = 200;

export async function campaignPage(rows: CampaignRow[] | null, filters: string, cursor?: string) {
  const keys = (rows ?? [])
    .map((row) => ({ row, key: JSON.stringify([row.platform, row.accountId, row.id]) }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const offset = cursor ? Number(cursor.split('.')[0]) : 0;
  const more = offset + pageSize < keys.length;
  const digest =
    cursor || more ? await sha256(JSON.stringify([filters, keys.map((entry) => entry.key)])) : '';
  if (cursor && (offset >= keys.length || offset % pageSize !== 0 || cursor !== offset + '.' + digest))
    throw new ToolError('Campaigns or filters changed. Restart list_campaigns without a cursor.');
  return {
    next_cursor: more ? offset + pageSize + '.' + digest : null,
    campaigns: rows
      ? keys.slice(offset, offset + pageSize).map(({ row }) => ({
          ...sharedCampaign(row),
          status: row.status ?? null,
        }))
      : null,
  };
}

export async function execute(
  baseScope: GrantContext,
  owner: string | null,
  name: string,
  args: Record<string, unknown>,
  grantId: string,
) {
  const spec = toolsFor(owner).find((item) => item.name === name);
  if (
    !spec ||
    Object.keys(args).some((key) => !Object.hasOwn(spec.inputSchema.properties, key)) ||
    spec.inputSchema.required.some((key) => !Object.hasOwn(args, key))
  )
    throw new ToolError('Check tools/list for allowed tools and parameters.');
  const projects = await sharedProjects(baseScope, grantId, Boolean(owner && name === 'list_projects'));
  if (name === 'list_projects') return { projects };
  const projectId = args.project_id === undefined && projects.length === 1 ? projects[0].id : args.project_id;
  if (typeof projectId !== 'string' || !projects.some((p) => p.id === projectId))
    throw new ToolError('Pass project_id from list_projects. Request each project separately.');
  const ctx = { ...baseScope, projectId };
  if (owner && diagnostics.includes(spec)) return diagnose(ctx, owner, name, args.account_id);
  const { start, end, platform, cursor } = args;
  if (
    typeof start !== 'string' ||
    typeof end !== 'string' ||
    (platform !== undefined && !isPlatform(platform)) ||
    (cursor !== undefined &&
      (typeof cursor !== 'string' || !/^[1-9]\d{0,8}\.[a-zA-Z0-9_-]{43}$/.test(cursor)))
  )
    throw new ToolError(
      'Provide dates, a supported platform and the cursor from the previous page when continuing.',
    );
  const params = new URLSearchParams({ start, end, project: ctx.projectId });
  if (platform) params.set('platform', platform);
  const report = await reportCampaigns(params, reportSources(ctx), new Date(ctx.now())).catch((error) => {
    if (error instanceof ReportInputError)
      throw new ToolError(
        'Use an inclusive range of 1–93 days ending by today UTC and a platform assigned to this project.',
      );
    throw error;
  });
  const { status, complete, includesToday, conversionNote, sources, campaigns } = report;
  const base = {
    project: ctx.projectId,
    start,
    end,
    platform: platform ?? null,
    status,
    complete,
    includesToday,
    conversionNote,
  };
  if (name === 'get_source_health')
    return {
      ...base,
      sources: sources.map(({ platform, status, detail, accounts }) => ({
        platform,
        status,
        detail,
        accounts: accounts?.map(({ id, status }) => ({ id, status })),
      })),
    };
  if (name === 'compare_platforms')
    return {
      ...base,
      sources: sources.map(({ platform, status, totals }) => ({ platform, status, totals })),
    };
  if (name === 'list_campaigns')
    return { ...base, ...(await campaignPage(campaigns, params.toString(), cursor)) };
  return { ...base, totals: report.totals };
}
