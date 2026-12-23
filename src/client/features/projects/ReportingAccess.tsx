import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Copy, KeyRound } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/client/components/ui/button';
import { Input } from '@/client/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/client/components/ui/dialog';
import { call } from '@/client/lib/sources';
import type { Project, ProjectAccount } from '@/client/lib/projects';
import { MCP_PATH, validClient, type Grant, type GrantList } from '@/lib/grant-model';

function scopeLabel(mcp: boolean, diagnostics: boolean) {
  return diagnostics ? 'Reports + MCP + X diagnostics' : mcp ? 'Reports + MCP' : 'Reports only';
}

const day = 86400000;
const date = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const stamp = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const send = (project: string, values: object) =>
  call<GrantList>('/api/report-grants', { method: 'POST', body: JSON.stringify({ project, ...values }) });
const guide = 'https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/';

function CopyButton({ value, label }: { value: string; label: string }) {
  return (
    <Button
      size="sm"
      variant="outline"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          toast.success(label + ' copied');
        } catch {
          toast.error('Allow clipboard access and retry.');
        }
      }}
    >
      <Copy aria-hidden />
      {label}
    </Button>
  );
}

export async function confirmReportChanges(changes: { id: string | null; effect: string }[]) {
  const effects = new Map<string, string>();
  for (const item of changes) if (item.id) effects.set(item.id, item.effect);
  try {
    const warnings = await Promise.all(
      [...effects].map(async ([id, effect]) => {
        const list = await send(id, { action: 'list' });
        const names = list.grants.filter((g) => !g.revoked && g.expires > Date.now()).map((g) => g.label);
        return names.length ? effect + ' · ' + names.join(', ') : '';
      }),
    );
    return (
      !warnings.some(Boolean) || window.confirm(['Change reporting access?', ...warnings.filter(Boolean)].join('\n'))
    );
  } catch {
    toast.error('Unable to verify reporting access. Refresh Projects and retry.');
    return false;
  }
}

export function ReportingAccess({ project, accounts }: { project: Project; accounts: ProjectAccount[] }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button
        size="sm"
        variant="outline"
        aria-label={'API & MCP for ' + project.name}
        onClick={() => setOpen(true)}
      >
        <KeyRound aria-hidden />
        API &amp; MCP
      </Button>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>API &amp; MCP</DialogTitle>
          <DialogDescription className="break-words">
            {project.name} · Read only · {accounts.length} accounts
          </DialogDescription>
        </DialogHeader>
        {open && <Panel project={project} accounts={accounts} />}
      </DialogContent>
    </Dialog>
  );
}

function Panel({ project, accounts }: { project: Project; accounts: ProjectAccount[] }) {
  const cache=useQueryClient();
  const [step, setStep] = useState<'list' | 'add' | 'review' | 'extend' | 'revoke' | 'remove' | 'rotate'>('list');
  const [target, setTarget] = useState<Grant>();
  const [label, setLabel] = useState('');
  const [client, setClient] = useState('');
  const [scope, setScope] = useState('reports');
  const [invalid, setInvalid] = useState(false);
  const [expiry, setExpiry] = useState(date(Date.now() + 90 * day));
  const query = useQuery({
    queryKey: ['report-grants', project.id],
    queryFn: () => send(project.id, { action: 'list' }),
    retry: false,
    staleTime: 0,
  });
  const save = useMutation({
    mutationFn: (body: object) => send(project.id, body),
    onSuccess: async () => {
      setStep('list');
      setClient('');
      setLabel('');
      setTarget(undefined);
      toast.success('Reporting access updated');
      await cache.invalidateQueries({queryKey:['report-grants']});
    },
  });
  if (query.isError)
    return (
      <div role="alert">
        {query.error.message} <Button onClick={() => query.refetch()}>Retry</Button>
      </div>
    );
  if (!query.data) return <p role="status">Checking access…</p>;
  const { mode, grants, canDelegate, oauthEnabled } = query.data;
  const enabled = mode === 'enabled';
  const base = location.origin + '/api/v1/projects/' + project.id + '/campaigns';
  const test = base + '?start=' + date(Date.now() - 2 * day) + '&end=' + date(Date.now() - 2 * day);
  const command = [
    'set +x',
    `printf '%s\\n' "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID" "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET" | curl -q --proto '=https' --header @- -sS --max-time 60 -o /dev/null -w 'HTTP %{http_code} %{content_type}\\n' --url '${test}'`,
  ].join('\n');
  const instructions = `Create a dedicated Cloudflare service token for ${project.name}. Store the secret on the receiving server. Configure Service Auth for ${location.host}/api/v1/projects/* with this token only. Set ACCESS_REPORT_AUDIENCE to that separate application's AUD and redeploy. Keep the dashboard policy unchanged.`;
  const expires = Date.parse(expiry + 'T00:00:00Z');
  function start(next: typeof step, grant?: Grant) {
    save.reset();
    setClient('');
    setScope(grant?.diagnostics && canDelegate ? 'diagnostics' : grant?.mcp ? 'mcp' : 'reports');
    setInvalid(false);
    setTarget(grant);
    setLabel(next === 'rotate' ? grant?.label.slice(0, 48) + ' replacement' : '');
    setExpiry(date(Math.min(Date.now() + 365 * day, Math.max(Date.now(), grant?.expires ?? 0) + 90 * day)));
    setStep(next);
  }
  const access = (
    <p>
      Includes all current and future ad accounts in <strong>{project.name}</strong>. Changes to ads are disabled.
    </p>
  );
  return (
    <div className="min-w-0 space-y-4 text-sm">
      <details>
        <summary className="cursor-pointer">View accounts</summary>
        {accounts.length ? (
          accounts.map((a) => (
            <p className="break-all py-1" key={a.id}>
              {a.platform} · {a.name ?? a.customerId}
            </p>
          ))
        ) : (
          <p>Assign accounts in Projects to receive data.</p>
        )}
      </details>
      {save.isError && (
        <p role="alert" className="text-destructive">
          {save.error.message}
        </p>
      )}
      {step === 'list' ? (
        <>
          {oauthEnabled && (
            <section className="space-y-3 rounded-xl border bg-muted/40 p-4">
              <strong>Connect an AI assistant</strong>
              <p>Add this URL as a remote MCP server in your AI app. Choose OAuth, then choose one or more projects in the browser.</p>
              <code className="block break-all">{location.origin}/mcp</code>
              <CopyButton value={location.origin + '/mcp'} label="Copy MCP URL" />
              <p className="text-xs text-muted-foreground">Read access lasts 90 days. No API key needed. Only approve a connection you started.</p>
            </section>
          )}
          <details open={!oauthEnabled} className="space-y-3">
            <summary className="cursor-pointer">Advanced · Server integrations</summary>
            {!enabled ? (
              <div className="space-y-2">
                <strong>{mode === 'off' ? 'Reporting API is off' : 'Check the reporting audience'}</strong>
                <p>{instructions}</p>
                <CopyButton value={instructions} label="Copy setup steps" />
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <strong>Server integrations</strong>
                  <Button size="sm" onClick={() => start('add')}>
                    Add service token
                  </Button>
                </div>
                {!grants.some(g => !g.oauth) && (
                  <p className="text-muted-foreground">
                    No clients yet. Connect a tool to read this project’s campaign reports.
                  </p>
                )}
              </>
            )}
            {enabled && grants.some(g => !g.oauth && g.mcp && !g.revoked && g.expires > Date.now()) && <div className="space-y-2 rounded-lg bg-muted p-3">
              <strong>Service token connection</strong>
              <p>Use Streamable HTTP and the Cloudflare service token headers.</p>
              <CopyButton value={location.origin + MCP_PATH} label="Copy service URL" />
            </div>}
          </details>
          {grants.length > 0 && <strong className="block">Project connections</strong>}
          {grants.map((g) => {
            const active = !g.revoked && g.expires > Date.now();
            return (
              <section key={g.id} className="space-y-2 rounded-xl border p-3">
                <div className="flex flex-wrap justify-between gap-2">
                  <strong className="break-all">{g.label}</strong>
                  <span>
                    {g.revoked
                      ? 'Revoked'
                      : !active
                        ? 'Expired'
                        : !(g.oauth ? oauthEnabled : enabled)
                          ? 'Disabled'
                          : g.pending ? 'Authorization incomplete'
                          : g.expires - Date.now() < 7 * day
                            ? 'Expires within 7 days'
                            : 'Active'}
                  </span>
                </div>
                <div className="text-xs text-muted-foreground">
                  {scopeLabel(Boolean(g.mcp), Boolean(g.diagnostics))} · {g.oauth ? 'OAuth' : '…' + g.suffix + '.access'} · OpenADS expiry {new Date(g.expires).toISOString().slice(0, 10)} UTC
                </div>
                {Boolean(g.oauth) && <p className="break-words">{g.all_projects ? 'All current and future projects' : 'Shared projects'} · {g.project_names}</p>}
                <p aria-live="polite">{g.project_count>1 && "Across shared projects · "}{g.last_request ? g.outcome + ' · ' + stamp(g.last_request) : g.mcp ? 'No report or tool calls yet' : 'Never used'}</p>
                {g.last_complete && <p>Last complete report {g.project_count>1 && 'across this connection'} · {stamp(g.last_complete)}</p>}
                {g.project_count===1 && g.outcome === 'partial' && <p>Access verified. Check unavailable platforms in Sources.</p>}
                {g.project_count===1 && g.outcome === 'empty' && <p>Access verified. Assign ad accounts to see reports.</p>}
                {g.request_id && (
                  <details>
                    <summary>Request ID</summary>
                    {g.request_id}
                  </details>
                )}
                {active && !g.oauth && !g.renewable && <p>Only the original X owner can extend this grant. Rotating without X ownership defaults to reports and MCP.</p>}
                {active && (
                  <div className="flex flex-wrap gap-2">
                    {enabled && !g.oauth && (
                      <>
                        <Button size="sm" variant="outline" disabled={!g.renewable} onClick={() => start('extend', g)}>
                          Extend
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => start('rotate', g)}>
                          Rotate
                        </Button>
                      </>
                    )}
                    {Boolean(g.oauth) && g.project_count>1 && <Button size="sm" variant="outline" onClick={()=>start('remove',g)}>Remove this project</Button>}
                    <Button size="sm" variant="ghost" className="text-destructive" onClick={() => start('revoke', g)}>
                      {g.project_count>1 ? "Revoke all projects" : "Revoke"}
                    </Button>
                  </div>
                )}
              </section>
            );
          })}
          {enabled && grants.some((g) => !g.oauth && !g.revoked && g.expires > Date.now()) && (
            <section className="space-y-2">
              <strong>Test from your server</strong>
              <p>
                Set CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET in your environment. Run the test command, then
                check the result here.
              </p>
              <code className="block break-all text-xs">{test}</code>
              <div className="flex flex-wrap gap-2">
                <CopyButton value={test} label="Copy URL" />
                <CopyButton value={command} label="Copy test command" />
                <Button size="sm" disabled={query.isFetching} onClick={() => query.refetch()}>
                  {query.isFetching ? 'Checking…' : 'Check result'}
                </Button>
              </div>
              <details>
                <summary>No requests yet?</summary>Connecting and listing MCP tools do not count as calls. Run list_projects or request a report. Check both headers, the project URL and the Service Auth
                policy. Cloudflare may block expired tokens before they reach OpenADS.
              </details>
            </section>
          )}
        </>
      ) : (
        <fieldset disabled={save.isPending} className="min-w-0 space-y-4">
          {(step === 'add' || step === 'rotate') && (
            <>
              <p>
                {step === 'rotate'
                  ? 'Keep the old client active until the replacement returns a report. Then revoke the old client. '
                  : ''}
                Use a dedicated{' '}
                <a className="underline" href={guide} target="_blank" rel="noreferrer">
                  Cloudflare service token
                </a>{' '}
                authorized in the reporting app’s Service Auth policy.
              </p>
              <label className="block">
                Client name
                <Input
                  value={label}
                  maxLength={64}
                  placeholder="Warehouse sync"
                  onChange={(e) => setLabel(e.target.value)}
                />
              </label>
              <label className="block">
                Cloudflare Client ID
                <Input
                  autoComplete="off"
                  spellCheck={false}
                  value={client}
                  placeholder="… .access"
                  onChange={(e) => {
                    const v = e.target.value.trim();
                    const bad = v.length >= 32 && (!/^[a-f0-9]{32}/.test(v) || !'.access'.startsWith(v.slice(32)));
                    setInvalid(bad);
                    setClient(bad ? '' : v);
                  }}
                />
              </label>
              <p className={invalid ? 'text-destructive' : 'text-muted-foreground'} role="status">
                Paste only the ID ending in .access. Keep the secret on your server.
              </p>
              <label className="block">Access
                <select className="mt-1 block w-full rounded-lg border border-border bg-background p-2" value={scope} onChange={event => setScope(event.target.value)}>
                  <option value="reports">Reports only</option>
                  <option value="mcp">Reports + MCP</option>
                  <option disabled={!canDelegate} value="diagnostics">Reports + MCP + X diagnostics</option>
                </select>
              </label>
              {!canDelegate && <p>Only the admin who connected X via OAuth 2.0 can share pixel and conversion data.</p>}
            </>
          )}
          {scope === 'diagnostics' && step !== 'remove' && step !== 'revoke' && <p>Pixel and conversion diagnostics include all eligible, selected X accounts in this project, including accounts other admins assign later.</p>}
          {step === 'extend' && <strong>Extend access for {target?.label}</strong>}
          {step !== 'review' && step !== 'remove' && step !== 'revoke' && (
            <>
              <label className="block">
                OpenADS access expires at 00:00 UTC
                <Input
                  type="date"
                  min={date(Math.max(Date.now(), step === 'extend' ? (target?.expires ?? 0) : 0) + day)}
                  max={date(Date.now() + 366 * day)}
                  value={expiry}
                  onChange={(e) => setExpiry(e.target.value)}
                />
              </label>
              <p className="text-muted-foreground">Cloudflare expiry is separate. Access stops at the earlier date.</p>
            </>
          )}
          {step === 'review' && (
            <>
              <strong>
                {label} · {scopeLabel(scope !== 'reports', scope === 'diagnostics')} · until {expiry} UTC
              </strong>
              {access}
            </>
          )}
          {step==='remove' && <p>Stop sharing <strong>{project.name}</strong> with {target?.label}? Other shared projects stay connected. New projects will require approval.</p>}
          {step === 'revoke' && (
            <p>
              Revoke <strong>{target?.label}</strong> for {target?.all_projects ? "all current and future projects" : target?.project_names}? New requests will be denied immediately.
              Downloaded reports remain with the client. {!target?.oauth && 'Remove the token in Cloudflare afterwards.'}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button
              variant="outline"
              onClick={() => (step === 'review' ? setStep(target ? 'rotate' : 'add') : start('list'))}
            >
              {step === 'review' ? 'Back' : 'Cancel'}
            </Button>
            {step==='remove' ? <Button variant="destructive" onClick={()=>save.mutate({action:'remove_project',id:target?.id})}>Remove project access</Button> : step === 'revoke' ? (
              <Button variant="destructive" onClick={() => save.mutate({ action: 'revoke', id: target?.id })}>
                Revoke access
              </Button>
            ) : step === 'review' ? (
              <Button
                onClick={() =>
                  save.mutate({ action: 'add', label, client, expires, mcp: scope !== 'reports', diagnostics: scope === 'diagnostics', accounts: accounts.map((a) => a.id) })
                }
              >
                Grant read access
              </Button>
            ) : step === 'extend' ? (
              <Button
                disabled={!(expires > (target?.expires ?? 0))}
                onClick={() => save.mutate({ action: 'extend', id: target?.id, expires })}
              >
                Extend access
              </Button>
            ) : (
              <Button
                disabled={!validClient(client) || !label.trim() || !(expires > Date.now())}
                onClick={() => setStep('review')}
              >
                Review access
              </Button>
            )}
          </div>
        </fieldset>
      )}
    </div>
  );
}
