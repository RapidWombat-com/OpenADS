import { WorkerEntrypoint } from 'cloudflare:workers';
import { sendPurchase } from './lib/x-ads/purchase.ts';

export { default } from './handler.ts';

export class XConversions extends WorkerEntrypoint<Env> {
  purchase(input: unknown) {
    return sendPurchase(this.env, input, fetch, Date.now).catch(() => false);
  }
}
