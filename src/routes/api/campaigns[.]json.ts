import { createFileRoute } from '@tanstack/react-router';
import { appContext, methodNotAllowed } from '../../lib/api.ts';
import { appCampaignsResponse } from '../../lib/app-report.ts';

export const Route = createFileRoute('/api/campaigns.json')({
  server: {
    handlers: {
      GET: ({ request, context }) => appCampaignsResponse(new URL(request.url), appContext(context)),
      ANY: () => methodNotAllowed('GET, HEAD'),
    },
  },
});
