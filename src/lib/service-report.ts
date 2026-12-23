import { reportMode, serviceClient, type AccessConfig } from './access.ts';
import { json, apiError, methodNotAllowed } from './api.ts';
import { reportSources } from './app-report.ts';
import type { AppConfig } from './config.ts';
import { isRecordId, reportCampaigns, ReportInputError } from './reporting.ts';

export async function serviceReport(request: Request, env: AppConfig & AccessConfig, fetcher: typeof fetch = fetch) {
  const requestId = crypto.randomUUID();
  const missing = () => apiError('Report not found. Check the URL and grant.', 404, { requestId });
  const mode = reportMode(env);
  if (mode === 'off') return missing();
  const db = env.DB;
  if (mode !== 'enabled' || !db) return apiError('Check reporting configuration.', 503, { requestId });
  if (request.method !== 'GET') return methodNotAllowed('GET');
  const client = await serviceClient(request, env, fetcher);
  if (!client) return apiError('Unauthorized. Check the service token and audience.', 401, { requestId });
  const url = new URL(request.url);
  const project = /^\/api\/v1\/projects\/([^/]+)\/campaigns$/.exec(url.pathname)?.[1];
  if (!isRecordId(project)) return missing();
  const now = Date.now();
  const bucket = Math.floor(now / 60000);
  const grant = await db
    .prepare(
      `UPDATE report_grant SET bucket=?, hits=CASE WHEN bucket=? THEN hits+1 ELSE 1 END
    WHERE project_id=? AND client_id=? AND expires>? AND revoked IS NULL
    RETURNING id,workspace_id,hits`,
    )
    .bind(bucket, bucket, project, client, now)
    .first<{ id: string; workspace_id: string; hits: number }>();
  if (!grant) return missing();
  if (grant.hits > 30) {
    const response = apiError('Retry after one minute.', 429, { requestId });
    response.headers.set('Retry-After', '60');
    return response;
  }
  const record = (outcome: string) =>
    db
      .prepare(
        `UPDATE report_grant SET last_request=?,outcome=?,request_id=?,
    last_complete=CASE WHEN ?='available' THEN ? ELSE last_complete END WHERE id=? AND (last_request IS NULL OR last_request<=?)`,
      )
      .bind(now, outcome, requestId, outcome, now, grant.id, now)
      .run();
  try {
    const params = url.searchParams;
    if (
      !params.get('start') ||
      !params.get('end') ||
      [...params.keys()].some((k) => !['start', 'end', 'platform'].includes(k))
    )
      throw new ReportInputError('Use start, end and optionally platform.');
    params.set('project', project);
    const loaders = reportSources({
      env,
      db,
      workspaceId: grant.workspace_id,
      projectId: project,
      fetcher,
      now: Date.now,
    });
    const report = await reportCampaigns(params, loaders, new Date(now));
    const sources = report.sources.map(({ platform, status, detail, accounts }) => ({
      platform,
      status,
      detail,
      accounts: accounts?.map(({ id, currency, timeZone, status }) => ({ id, currency, timeZone, status })),
    }));
    const campaigns =
      report.campaigns?.map(
        ({ id, platform, accountId, name, currency, spendMinor, impressions, clicks, platformConversions, metaActions }) => ({
          id,
          platform,
          accountId,
          name,
          currency,
          spendMinor,
          impressions,
          clicks,
          platformConversions,
          metaActions,
        }),
      ) ?? [];
    const status = !sources.length ? 'empty' : report.status;
    await record(status);
    return json(
      {
        schemaVersion: 1,
        requestId,
        projectId: project,
        start: report.filters.start,
        end: report.filters.end,
        generatedAt: new Date().toISOString(),
        includesToday: report.includesToday,
        status,
        sources,
        campaigns,
      },
      status === 'unavailable' || status === 'not_configured' ? 503 : 200,
    );
  } catch (error) {
    const invalid = error instanceof ReportInputError;
    await record(invalid ? 'invalid request' : 'failed');
    return apiError(
      invalid ? 'Check the dates, platform and duplicate parameters.' : 'Report unavailable. Retry later.',
      invalid ? 400 : 503,
      { requestId },
    );
  }
}
