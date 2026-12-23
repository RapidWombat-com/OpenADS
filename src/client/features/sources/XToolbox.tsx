import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Wrench, RefreshCw } from 'lucide-react';
import { Button } from '@/client/components/ui/button';
import { Input } from '@/client/components/ui/input';
import { call, type XAccountList } from '@/client/lib/sources';
import { xResult } from '@/client/lib/x-result';

type Tool = {
  name: string;
  description: string;
  group: string;
  mode: string;
  inputSchema: { properties?: Record<string, unknown>; required?: string[] };
};
const PATH = '/api/sources/x/tools';
const FIELD = 'w-full min-w-0 rounded-lg border border-border bg-background p-2 text-sm';
function Result({ output }: { output: ReturnType<typeof xResult> }) {
  const { rows, text } = output;
  const raw = (
    <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-muted p-3 text-xs">
      {text || 'X returned no content.'}
    </pre>
  );
  if (!rows.length) return <div role="status">{raw}</div>;
  return (
    <div className="space-y-2 [overflow-wrap:anywhere]">
      <p role="status" className="font-medium">
        {rows.length > 10 ? 'Showing 10 of ' : ''}
        {rows.length} {rows.length === 1 ? 'result' : 'results'}
      </p>
      <ul className="divide-y divide-border rounded-lg border border-border">
        {rows.slice(0, 10).map((row, index) => (
          <li key={index} className="p-3">
            <p className="font-medium">{String(row.name || row.id)}</p>
            <p className="text-xs text-muted-foreground">
              {[row.entity_status, row.approval_status, row.currency, row.country_code, row.name && row.id]
                .filter((value) => typeof value === 'string')
                .join(' · ')}
            </p>
          </li>
        ))}
      </ul>
      <details>
        <summary className="cursor-pointer py-2">Full response (JSON)</summary>
        {raw}
      </details>
    </div>
  );
}

function ToolForm({ tool, account }: { tool: Tool; account: string }) {
  const required =
    tool.mode === 'pause'
      ? [tool.name === 'update_campaign' ? 'campaign_id' : 'line_item_id']
      : (tool.inputSchema.required?.filter((key) => key !== 'account_id') ?? []);
  const [input, setInput] = useState(() =>
    JSON.stringify(Object.fromEntries(required.map((key) => [key, ''])), null, 2),
  );
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [output, setOutput] = useState<ReturnType<typeof xResult>>();
  const [error, setError] = useState('');
  const write = tool.mode !== 'read';
  const fields = (
    <div className="space-y-2">
      <details>
        <summary className="cursor-pointer">Input reference</summary>
        <pre className="max-h-64 overflow-auto text-xs">{JSON.stringify(tool.inputSchema, null, 2)}</pre>
      </details>
      <label className="block">
        Parameters (JSON) · {required.length ? 'Required: ' + required.join(', ') : 'No required fields'}
        <textarea
          className={FIELD + ' mt-1 font-mono'}
          rows={4}
          value={input}
          disabled={busy || review}
          onChange={(event) => {
            setInput(event.target.value);
            setError('');
            setOutput(undefined);
          }}
          spellCheck={false}
        />
      </label>
    </div>
  );
  async function run() {
    let args: unknown;
    try {
      args = JSON.parse(input);
      if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error();
      const values = new Map(Object.entries(args));
      const missing = required.filter(
        (key) => !values.has(key) || values.get(key) === '' || values.get(key) === null,
      );
      if (missing.length) {
        setError('Complete the required fields: ' + missing.join(', '));
        return;
      }
    } catch {
      setError('Enter a JSON object with quoted field names.');
      return;
    }
    if (write && !review) {
      setError('');
      setOutput(undefined);
      setReview(true);
      return;
    }
    setBusy(true);
    setError('');
    setOutput(undefined);
    try {
      const result = await call<{ content: unknown }>(PATH, {
        method: 'POST',
        body: JSON.stringify({ account, name: tool.name, args, confirm: write ? tool.name : undefined }),
      });
      setOutput(xResult(result.content));
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Check X before retrying.');
    } finally {
      setBusy(false);
      setReview(false);
    }
  }
  return (
    <div className="space-y-3 text-sm">
      <p className="break-words">{tool.description}</p>
      {tool.mode === 'blocked' ? (
        <p>This action is disabled. OpenADS cannot activate ads or change live delivery.</p>
      ) : (
        <>
          {tool.mode === 'draft' && <strong>Draft only. Leave status out.</strong>}
          {tool.mode === 'pause' && <strong>Pause only. Enter the ID and no other fields.</strong>}
          {required.length || write ? (
            fields
          ) : (
            <details>
              <summary className="cursor-pointer py-2">Optional parameters</summary>
              {fields}
            </details>
          )}
          <p className="text-muted-foreground">
            {tool.inputSchema.properties?.account_id
              ? 'Ad account · ' + account
              : 'Applies to your X login across accounts.'}
          </p>
          {review && (
            <p role="alert">
              Confirm {tool.name} for {tool.inputSchema.properties?.account_id ? account : 'your X login'}{' '}
              with the values above. This changes X immediately.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy} pending={busy} onClick={() => void run()}>
              {review ? 'Confirm change' : write ? 'Review change' : 'Run query'}
            </Button>
            {review && (
              <Button variant="outline" disabled={busy} onClick={() => setReview(false)}>
                Cancel
              </Button>
            )}
          </div>
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
          {output && <Result output={output} />}
        </>
      )}
    </div>
  );
}

const shortcuts = [
  ['list_campaigns', 'Campaigns'],
  ['list_web_event_tags', 'Conversion events'],
  ['list_ads_accounts', 'All accounts'],
];

export function Toolbox({ accounts }: { accounts: XAccountList['accounts'] }) {
  const [filter, setFilter] = useState('');
  const [name, setName] = useState('');
  const [selected, setSelected] = useState('');
  const list = useQuery({
    queryKey: ['x-tools'],
    queryFn: () => call<{ tools: Tool[] }>(PATH, { method: 'POST', body: '{}' }),
    enabled: false,
    retry: false,
    gcTime: 0,
  });
  const account = accounts.find((row) => row.id === selected)?.id ?? accounts[0]?.id;
  if (!account) return <p>Save an eligible account below to use X tools.</p>;
  const available = shortcuts.filter(([key]) =>
    list.data?.tools.some((item) => item.name === key && item.mode === 'read'),
  );
  const matches =
    list.data?.tools.filter((tool) =>
      (tool.group + ' ' + tool.name.replaceAll('_', ' ') + ' ' + tool.name)
        .toLowerCase()
        .includes(filter.toLowerCase()),
    ) ?? [];
  const tool = matches.find((item) => item.name === name);
  return (
    <div className="min-w-0 space-y-3 [overflow-wrap:anywhere]">
      {!list.data && (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-muted-foreground">Explore campaigns, check conversions and prepare drafts.</p>
          <Button
            className="min-h-11 sm:min-h-9"
            pending={list.isFetching}
            disabled={list.isFetching}
            onClick={() => void list.refetch()}
          >
            <Wrench />
            {list.isFetching ? 'Loading tools…' : 'Open X tools'}
          </Button>
        </div>
      )}
      {list.isError && <p role="alert">Check X permissions and try loading tools again.</p>}
      {list.data && (
        <>
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-semibold">
              X tools <span className="text-muted-foreground">{list.data.tools.length}</span>
            </h3>
            <Button
              size="sm"
              variant="ghost"
              pending={list.isFetching}
              disabled={list.isFetching}
              onClick={() => void list.refetch()}
            >
              <RefreshCw />
              Refresh
            </Button>
          </div>
          {accounts.length > 1 && (
            <select
              aria-label="Ad account"
              className={FIELD}
              value={account}
              onChange={(event) => setSelected(event.target.value)}
            >
              {accounts.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name} · {row.id}
                </option>
              ))}
            </select>
          )}
          {available.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {available.map(([key, label]) => (
                <Button
                  key={key}
                  variant={name === key ? 'secondary' : 'outline'}
                  aria-pressed={name === key}
                  onClick={() => {
                    setFilter('');
                    setName(key);
                  }}
                >
                  {label}
                </Button>
              ))}
            </div>
          )}
          <Input
            aria-label="Filter X tools"
            placeholder="Search campaigns, pixel, web event tags…"
            value={filter}
            onChange={(event) => {
              setFilter(event.target.value);
              setName('');
            }}
          />
          <select
            aria-label="X tool"
            className={FIELD}
            value={name}
            onChange={(event) => setName(event.target.value)}
          >
            <option value="">
              {matches.length ? 'Choose a tool (' + matches.length + ')' : 'No matches. Try another search.'}
            </option>
            {Array.from(new Set(matches.map((item) => item.group))).map((group) => (
              <optgroup key={group} label={group}>
                {matches
                  .filter((item) => item.group === group)
                  .map((item) => (
                    <option key={item.name} value={item.name}>
                      {item.name.replaceAll('_', ' ')} · {item.mode}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
          {tool && <ToolForm key={account + ':' + name} tool={tool} account={account} />}
        </>
      )}
    </div>
  );
}
