import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestHarness } from 'wrangler';

process.env.CLOUDFLARE_CF_FETCH_ENABLED = 'false';

test('built Worker serves XConversions over a service binding and rejects unconfigured purchases', async () => {
  const harness = createTestHarness({
    root: fileURLToPath(new URL('../', import.meta.url)),
    workers: [
      { config: {
        name: 'x-conversions-caller',
        main: 'tests/fixtures/x-conversions-caller.mjs',
        compatibility_date: '2026-11-20',
        services: [{ binding: 'X_CONVERSIONS', service: 'openads', entrypoint: 'XConversions' }],
      } },
      { configPath: 'dist/server/wrangler.json' },
    ],
  });
  try {
    await harness.listen();
    const response = await harness.fetch('/', { method: 'POST', body: '{}' });
    assert.equal(response.status, 200);
    assert.equal(await response.json(), false);
  } finally {
    await harness.close();
  }
});
