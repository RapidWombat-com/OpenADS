import { oauth } from './lib/mcp/oauth.ts';
import { consent } from './lib/mcp/consent.ts';
import { authorizePath, publicPaths } from './lib/mcp/registration.ts';
import { mcp } from './lib/mcp/server.ts';
import { MCP_PATH } from './lib/grant-model.ts';
import { xPaths, xRoute } from './lib/x-ads/routes.ts';
import start from '@tanstack/react-start/server-entry';
import { changeOpenAI } from './lib/openai-ads.ts';
import { serviceReport } from './lib/service-report.ts';
import { grants } from './lib/grants.ts';
import { apiError } from './lib/api.ts';
import { protect, secure } from './lib/access.ts';

// Gate Start and assets alike, including in local development. The nonce is
// created only after Access succeeds and is shared by the CSP header and SSR.
// The verified Access identity is the only identity routes ever see.
export default {
  fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (publicPaths.has(path)) {
      return oauth(request, env).then(result => secure(result)).catch(() => secure(apiError('Check MCP OAuth configuration and retry.', 503)));
    }
    if (path === MCP_PATH) {
      return mcp(request, env).then(result => secure(result)).catch(() => secure(apiError('Check MCP storage and retry.', 503)));
    }
    if (path.startsWith('/api/v1/projects/')) {
      return serviceReport(request, env).then(result => secure(result)).catch(() => secure(apiError('Check reporting storage and retry.', 503)));
    }
    return protect(request, env, async (nonce, identity) => {
      if (path === authorizePath) return consent(request, {env, identity, fetcher: fetch, now: Date.now}, nonce);
      if (xPaths.has(path)) return xRoute(request, { env, identity, fetcher: fetch, now: Date.now });
      if (path === '/api/sources/openai') return changeOpenAI(request, {env, identity, fetcher: fetch, now: Date.now});
      if (path === '/api/report-grants') return grants(request, {env, identity, fetcher: fetch, now: Date.now});
      if (new URL(request.url).pathname.startsWith('/assets/')) {
        return env.ASSETS.fetch(request);
      }
      return start.fetch(request, { context: { cloudflare: { env }, nonce, identity } });
    });
  },
} satisfies ExportedHandler<Env>;
