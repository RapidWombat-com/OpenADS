import assert from 'node:assert/strict';
import test from 'node:test';
import { canConnectXAds, selectablePlatforms } from '../src/client/lib/platforms.ts';
import type { Platform, Source } from '../src/client/lib/report.ts';
import type { SourcesSummary } from '../src/client/lib/sources.ts';

const google = { platform: 'google' } as const;
const meta = { platform: 'meta' } as const;
const x = { platform: 'x' } as const;
const source = (platform: Platform, status: Source['status']): Source => ({ platform, status, totals: null });
const selected = { accountsDiscoveredAt: null, eligibleAccounts: 1, selectedAccounts: 1 };
const summary: SourcesSummary = {
  workspace: { name: 'Fixture', role: 'admin' },
  google: { available: true, canSetUp: false, clientSource: 'deployment', connection: null },
  meta: { available: true, canSetUp: false, appSource: 'deployment', conversion: null, connection: null },
  x: { available: true, connection: null },
};

test('platform choices follow selected project accounts even when a report is filtered or a source fails', () => {
  const reported = [source('meta', 'unavailable')];
  assert.deepEqual(selectablePlatforms({ scoped: true, projectAccounts: [meta, google, meta], reported }), ['google', 'meta']);
  assert.deepEqual(selectablePlatforms({ scoped: true, projectAccounts: [meta], reported: [source('x', 'available')] }), ['meta']);
  assert.deepEqual(selectablePlatforms({ scoped: true, projectAccounts: [] }), []);
  assert.deepEqual(selectablePlatforms({ scoped: false, projectAccounts: [x, google] }), ['google', 'x']);
});

test('if projects fail, a scoped report only offers its known sources and workspace counts only apply to an unscoped view', () => {
  const sources = { ...summary, x: { available: true, connection: selected } };
  const reported = [source('meta', 'available'), source('google', 'not_configured')];
  assert.deepEqual(selectablePlatforms({ scoped: true, sources }), []);
  assert.deepEqual(selectablePlatforms({ scoped: true, sources, reported }), ['meta']);
  assert.deepEqual(selectablePlatforms({ scoped: false, sources, reported }), ['meta', 'x']);
});

test('Connect X Ads is a workspace-admin action for a ready instance with no saved X grant', () => {
  assert.equal(canConnectXAds(summary), true);
  assert.equal(canConnectXAds({ ...summary, workspace: { name: 'Fixture', role: 'member' } }), false);
  assert.equal(canConnectXAds({ ...summary, workspace: null }), false);
  assert.equal(canConnectXAds({ ...summary, x: { available: false, connection: null } }), false);
  assert.equal(canConnectXAds({ ...summary, x: { available: true, connection: { ...selected, selectedAccounts: 0 } } }), false);
  assert.equal(canConnectXAds({ ...summary, x: { available: true, connection: selected } }), false);
  assert.equal(canConnectXAds(undefined), false);
});
