import assert from 'node:assert/strict';
import test from 'node:test';
import { campaignPage } from '../src/lib/mcp/tools.ts';
import type { CampaignRow } from '../src/lib/providers/types.ts';

test('campaign pages survive reordering and reject changed membership or filters', async () => {
  const rows: CampaignRow[] = Array.from({ length: 205 }, (_, i) => ({
    id: String(i),
    platform: 'x',
    accountId: 'one',
    name: 'Example',
    currency: 'USD',
    impressions: 2,
    clicks: 1,
    spendMinor: 5,
    platformConversions: null,
  }));
  const first = await campaignPage(rows, 'project');
  const cursor = first.next_cursor;
  assert.ok(cursor);
  assert.match(cursor, /^200\.[a-zA-Z0-9_-]{43}$/);
  const second = await campaignPage(rows.reverse(), 'project', cursor);
  assert.equal(second.next_cursor, null);
  assert.ok(first.campaigns && second.campaigns);
  assert.equal(new Set([...first.campaigns, ...second.campaigns].map((row) => row.id)).size, rows.length);
  await assert.rejects(campaignPage(rows.slice(1), 'project', cursor), /Restart/);
  await assert.rejects(campaignPage(rows, 'other', cursor), /Restart/);
});
