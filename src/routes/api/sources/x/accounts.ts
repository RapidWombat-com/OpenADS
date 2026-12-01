import { createFileRoute } from '@tanstack/react-router';
import { appContext, methodNotAllowed } from '../../../../lib/api.ts';
import { changeXSource, xAccountsResponse } from '../../../../lib/x-ads/service.ts';

export const Route = createFileRoute('/api/sources/x/accounts')({
  server: {
    handlers: {
      GET: ({ context }) => xAccountsResponse(appContext(context)),
      POST: ({ request, context }) => changeXSource(request, appContext(context), 'accounts'),
      ANY: () => methodNotAllowed('GET, HEAD, POST'),
    },
  },
});
