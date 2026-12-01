import { createFileRoute } from '@tanstack/react-router';
import { appContext, methodNotAllowed } from '../../../../lib/api.ts';
import { changeXSource } from '../../../../lib/x-ads/service.ts';

export const Route = createFileRoute('/api/sources/x/disconnect')({
  server: {
    handlers: {
      POST: ({ request, context }) => changeXSource(request, appContext(context), 'disconnect'),
      ANY: () => methodNotAllowed('POST'),
    },
  },
});
