import type { AppContext } from './api.ts';
import { googleReportSource } from './google-ads/service.ts';
import { metaReportSource } from './meta-ads/service.ts';
import { reportTimeZones, resolveReportScope } from './projects.ts';
import { campaignsResponse, fetchBudget } from './reporting.ts';
import { xReportSource } from './x-ads/service.ts';

export function appCampaignsResponse(url: URL, ctx: AppContext): Promise<Response> {
  // One budget per invocation for every provider fetch (REPORT_FETCH_LIMIT); it lives only as long as this call.
  const budget = fetchBudget(ctx.fetcher);
  // Each source gets its own lease, closed when the source returns, so a request
  // still running after a provider deadline cannot spend what X was offered.
  const leased = async <T>(run: (sourceCtx: AppContext) => Promise<T>): Promise<T> => {
    const lease = budget.lease();
    try {
      return await run({ ...ctx, fetcher: lease.fetcher });
    } finally {
      lease.close();
    }
  };
  return campaignsResponse(url, {
    google: (window, scope) => leased(sourceCtx => googleReportSource(sourceCtx, window, scope)),
    meta: (window, scope) => leased(sourceCtx => metaReportSource(sourceCtx, window, scope)),
    // Runs after Google and Meta have settled: X may use only what they left.
    x: (window, scope) => {
      const left = budget.remaining();
      return leased(sourceCtx => xReportSource(sourceCtx, window, scope, left));
    },
    scope: filter => resolveReportScope(ctx, filter),
    timeZones: (scope, platforms) => reportTimeZones(ctx, scope, platforms),
  }, new Date(ctx.now()));
}
