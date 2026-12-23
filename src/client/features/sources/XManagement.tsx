import { xFeedback } from '@/lib/x-ads/feedback';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { CopyField } from '@/client/components/CopyField';
import { Button } from '@/client/components/ui/button';
import { Settings2 } from 'lucide-react';
import { PlatformMark } from '@/client/components/PlatformMark';
import { Toolbox } from './XToolbox';
import { call, type XAccountList } from '@/client/lib/sources';

type Status = { configured: boolean; callback: string; connected: boolean; canManage: boolean };
export function XManagement({ data }: { data: XAccountList }) {
  const status = useQuery({
    queryKey: ['x-oauth', data.connection?.accountsDiscoveredAt ?? null],
    queryFn: () => call<Status>('/api/oauth/x/status'),
    retry: false,
  });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  useEffect(() => {
    const code = new URLSearchParams(window.location.search).get('x');
    if (code && code !== 'connected')
      setMessage(Object.entries(xFeedback).find(([key]) => key === code)?.[1] ?? '');
  }, []);
  async function connect() {
    setPending(true);
    try {
      const start = await call<{ authorizationUrl: string }>('/api/oauth/x/start', { method: 'POST' });
      const url = new URL(start.authorizationUrl);
      if (url.origin !== 'https://x.com' || url.pathname !== '/i/oauth2/authorize') throw new Error();
      window.location.assign(url.href);
    } catch {
      setPending(false);
      setError('Check X configuration and try again.');
    }
  }
  if (!status.data)
    return <p>{status.isError ? 'Check X OAuth configuration.' : 'Checking X connection…'}</p>;
  const { configured, canManage, callback, connected } = status.data;
  const upgrading = Boolean(data.connection) && !connected;
  const action = connected ? 'Reconnect X' : upgrading ? 'Upgrade to OAuth 2.0' : 'Connect with X';
  const current = connected ? 'OAuth 2.0' : upgrading ? 'OAuth 1.0a' : 'Not connected';
  const selected = data.accounts.filter((row) => row.selected && row.eligible && !row.stale);
  const settings = (
    <div className="space-y-3">
      <div className="space-y-2">
        {!configured && <p role="status">Complete Developer setup below to enable OAuth 2.0.</p>}
        <Button
          className="w-full sm:w-auto"
          variant={connected ? 'outline' : 'default'}
          disabled={!configured || pending}
          pending={pending}
          onClick={() => void connect()}
        >
          {pending ? 'Opening X…' : action}
        </Button>
        {error && <p role="alert">{error}</p>}
        <p className="text-xs leading-relaxed text-muted-foreground">
          X will ask for Ads read and write, media and offline access. OpenADS cannot activate campaigns.
        </p>
      </div>
      <details open={!configured}>
        <summary className="cursor-pointer font-medium">Developer setup</summary>
        <p className="my-2 break-words">
          In the{' '}
          <a className="underline" href="https://console.x.com/" target="_blank" rel="noreferrer">
            X Developer Console
          </a>
          , use a dedicated Production Native App with an Ads plan and Read and write permissions. Set the
          Worker binding X_OAUTH_CLIENT_ID to its OAuth 2.0 Client ID.
        </p>
        <CopyField label="Callback URL" value={callback} />
      </details>
    </div>
  );
  return (
    <section
      aria-labelledby="x-connection"
      className="min-w-0 space-y-4 rounded-xl border border-border bg-card p-4 text-sm sm:p-5"
    >
      <div className="flex items-center gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-border bg-background">
          <PlatformMark platform="x" decorative />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="x-connection" className="text-base font-semibold">
              X Ads
            </h2>
            {connected && (
              <span
                role="status"
                className="inline-flex items-center gap-1.5 rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary"
              >
                <span className="size-1.5 rounded-full bg-current" />
                Connected
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">
            {connected &&
              selected.length > 0 &&
              (selected.length === 1 ? selected[0].name + ' · ' : selected.length + ' accounts · ')}
            {upgrading && 'Current · '}
            {current}
          </p>
        </div>
      </div>
      {message && (
        <div role="alert" className="space-y-1 rounded-lg border border-destructive/40 bg-destructive/5 p-3">
          <strong>
            {upgrading ? 'Upgrade incomplete. OAuth 1.0a is still selected.' : 'X connection not updated.'}
          </strong>
          <p>{message}</p>
        </div>
      )}
      {upgrading && (
        <div className="space-y-1">
          <h3 className="font-semibold">Unlock X Ads tools with OAuth 2.0</h3>
          <p className="text-muted-foreground">
            Sign in with the same X account. Your selected accounts and projects will stay in place.
          </p>
        </div>
      )}
      {connected ? (
        <>
          {canManage ? (
            <Toolbox accounts={selected} />
          ) : (
            <p>Only the admin who connected X can use X Ads tools.</p>
          )}
          <details className="group border-t border-border pt-2" open={!configured || Boolean(error)}>
            <summary className="flex min-h-10 cursor-pointer list-none items-center gap-2 font-medium text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
              <Settings2 className="size-4" />
              Connection settings
              <span className="ml-auto group-open:hidden" aria-hidden="true">
                +
              </span>
              <span className="ml-auto hidden group-open:inline" aria-hidden="true">
                −
              </span>
            </summary>
            {settings}
          </details>
        </>
      ) : (
        settings
      )}
    </section>
  );
}
