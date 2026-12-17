import type { ReportContext } from './api.ts';
import { googleReportSource } from './google-ads/service.ts';
import { metaReportSource } from './meta-ads/service.ts';
import { reportTimeZones, resolveReportScope } from './projects.ts';
import { campaignsResponse, fetchBudget, type ReportSources } from './reporting.ts';
import { openAIReport } from './openai-ads.ts';
import { xReportSource } from './x-ads/service.ts';

export function appCampaignsResponse(url: URL, ctx: ReportContext): Promise<Response> {
  return campaignsResponse(url, reportSources(ctx), new Date(ctx.now()));
}

export function reportSources(ctx: ReportContext): ReportSources {
  // One budget per invocation for every provider fetch (REPORT_FETCH_LIMIT); it lives only as long as this call.
  const budget = fetchBudget(ctx.fetcher);
  // Each source gets its own lease, closed when the source returns, so a request
  // still running after a provider deadline cannot spend what X was offered.
  const leased = async <T>(run: (sourceCtx: ReportContext) => Promise<T>): Promise<T> => {
    const lease = budget.lease();
    try {
      return await run({ ...ctx, fetcher: lease.fetcher });
    } finally {
      lease.close();
    }
  };
  return {
    google: (window, scope) => leased(sourceCtx => googleReportSource(sourceCtx, window, scope)),
    meta: (window, scope) => leased(sourceCtx => metaReportSource(sourceCtx, window, scope)),
    // Runs after Google and Meta have settled: X may use only what they left.
    x: (window, scope) => {
      const left = budget.remaining();
      return leased(sourceCtx => xReportSource(sourceCtx, window, scope, left));
    },
    openai: (window, scope) => leased(sourceCtx => openAIReport(sourceCtx, window, scope)),
    scope: filter => resolveReportScope(ctx, filter),
    timeZones: (scope, platforms) => reportTimeZones(ctx, scope, platforms),
  };
}
