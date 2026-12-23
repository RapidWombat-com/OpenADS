import assert from 'node:assert/strict';
import test from 'node:test';
import { xResult } from '../src/client/lib/x-result.ts';

test('X account results retain all fields and unwrap the MCP text envelope', () => {
  const data = [{ name: 'Example', approval_status: 'ACCEPTED', id: '123' }];
  const payload = { data, next_cursor: 'next' };
  const result = xResult([{ type: 'text', text: JSON.stringify(payload) }]);
  assert.deepEqual(result.rows, data);
  assert.deepEqual(JSON.parse(result.text), payload);
});

test('X results keep plain text, mixed responses and unknown shapes readable', () => {
  assert.equal(xResult([{ type: 'text', text: 'No campaigns' }]).text, 'No campaigns');
  const mixed = [{ id: '123' }, null];
  assert.deepEqual(xResult(mixed).rows, []);
  assert.deepEqual(JSON.parse(xResult(mixed).text), mixed);
  assert.deepEqual(xResult({ data: { id: 'abc' } }).rows, [{ id: 'abc' }]);
});
