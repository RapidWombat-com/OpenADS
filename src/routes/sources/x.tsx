import { createFileRoute } from '@tanstack/react-router';
import { XAdsPage } from '@/client/features/sources/XAdsPage';

export const Route = createFileRoute('/sources/x')({
  head: () => ({ meta: [{ title: 'X Ads · OpenADS' }] }),
  component: XAdsPage,
});
