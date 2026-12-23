import { discard, isRecord, readPayload, successful } from '../providers/http.ts';
import type { Fetcher } from '../providers/types.ts';
import { catalog, policy } from './catalog.ts';

const ENDPOINT = 'https://ads-api.x.com/mcp';
const INVALID = 'Refresh X tools and check your X Ads permissions.';

function eventReader(id: number) {
  let pending = '';
  return (chunk: string) => {
    pending += chunk;
    if (!chunk.includes('\n')) return;
    const events = pending.split(/\r?\n\r?\n/);
    pending = events.pop() ?? '';
    for (const event of events) {
      const data = event.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5)).join('\n');
      if (!data) continue;
      const message: unknown = JSON.parse(data);
      if (isRecord(message) && message.id === id) return message;
    }
  };
}

export async function xMcp(fetcher: Fetcher, token: string) {
  const signal = AbortSignal.timeout(25000);
  const headers = new Headers({ Authorization: 'Bearer ' + token, Accept: 'application/json, text/event-stream',
    'Content-Type': 'application/json' });
  let sequence = 0;
  async function rpc(method: string, params: Record<string, unknown>, notify = false) {
    const id = notify ? undefined : ++sequence;
    const response = await fetcher(ENDPOINT, { method: 'POST', headers, signal, redirect: 'manual',
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) });
    if (response.redirected || !response.ok || notify || !successful(response)) {
      discard(response);
      if (notify && response.ok && !response.redirected) return {};
      throw new Error(INVALID);
    }
    const session = response.headers.get('Mcp-Session-Id');
    if (method === 'initialize' && session) headers.set('Mcp-Session-Id', session);
    const events = response.headers.get('Content-Type')?.startsWith('text/event-stream');
    const message = await readPayload(response, 2000000, JSON.parse, signal, events && id ? eventReader(id) : undefined);
    if (!isRecord(message) || message.jsonrpc !== '2.0' || message.id !== id || !isRecord(message.result)
      || message.error || message.result.isError) throw new Error(INVALID);
    return message.result;
  }
  const init = await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {},
    clientInfo: { name: 'OpenADS', version: '1' } });
  if (typeof init.protocolVersion !== 'string' || !['2025-11-25', '2025-06-18', '2025-03-26'].includes(init.protocolVersion)) {
    throw new Error(INVALID);
  }
  headers.set('MCP-Protocol-Version', init.protocolVersion);
  await rpc('notifications/initialized', {}, true);
  const tools = new Map<string, { name: string; group: string; description: string; inputSchema: Record<string, unknown>; mode: string }>();
  let cursor: string | undefined;
  for (let page = 0; page < 12; page++) {
    const list = await rpc('tools/list', { cursor });
    if (!Array.isArray(list.tools)) throw new Error(INVALID);
    for (const item of list.tools) {
      if (!isRecord(item) || typeof item.name !== 'string' || !isRecord(item.inputSchema)) continue;
      const group = catalog.get(item.name);
      if (!group) continue;
      tools.set(item.name, { name: item.name, group, description: typeof item.description === 'string' ? item.description : '',
        inputSchema: item.inputSchema, mode: policy(item.name) });
    }
    if (!list.nextCursor) return { tools, call: (name: string, args: Record<string, unknown>) =>
      rpc('tools/call', { name, arguments: args }) };
    if (typeof list.nextCursor !== 'string') throw new Error(INVALID);
    cursor = list.nextCursor;
  }
  throw new Error(INVALID);
}
