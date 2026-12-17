import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ExternalLink } from 'lucide-react';
import { Button } from '@/client/components/ui/button';
import { Input } from '@/client/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/client/components/ui/dialog';
import { call, SourcesError, type SourcesSummary } from '@/client/lib/sources';
import { SourceCard } from './SourceCard';

export function OpenAIAdsCard({ summary }: { summary?: SourcesSummary }) {
  const source = summary?.openai;
  const account = source?.connection;
  const admin = summary?.workspace?.role === 'admin';
  const [dialog, setDialog] = useState<'connect' | 'disconnect' | null>(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const cache = useQueryClient();
  const disconnect = dialog === 'disconnect';
  const title = disconnect ? 'Disconnect OpenAI Ads' : account ? 'Replace API key' : 'Connect OpenAI Ads';
  const reset = () => {
    setDialog(null);
    setError('');
  };
  return (
    <SourceCard
      platform="openai"
      title="OpenAI Ads"
      badge={
        !source
          ? null
          : !source.available
            ? 'setup'
            : account
              ? account.status === 'active'
                ? 'connected'
                : 'expired'
              : 'not_connected'
      }
      actions={
        admin && source?.available ? (
          <>
            <Button variant="outline" onClick={() => setDialog('connect')}>
              {account ? 'Replace API key' : 'Connect OpenAI Ads'}
            </Button>
            {account && (
              <Button variant="ghost" className="text-destructive" onClick={() => setDialog('disconnect')}>
                Disconnect
              </Button>
            )}
          </>
        ) : null
      }
    >
      {account ? (
        <>
          <strong className="break-all">{account.name}</strong>
          <p>
            {account.currency} · {account.timeZone}
          </p>
          <Link className="underline" to="/projects">
            Manage project assignment
          </Link>
        </>
      ) : (
        <p className="text-muted-foreground">
          Track ChatGPT campaign spend, impressions, clicks and attributed conversions with one ad account per
          workspace.
        </p>
      )}
      <Dialog
        open={dialog !== null}
        onOpenChange={(open) => {
          if (!open && !pending) reset();
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>
              {disconnect
                ? 'Remove the saved key and its project assignment. Your campaigns keep running.'
                : account
                  ? 'Use a new key for the same ad account. Your project assignment stays in place.'
                  : 'In OpenAI Ads Manager, open Settings and create an Advertiser API key for the account you want to report on.'}
            </DialogDescription>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={async (e) => {
              e.preventDefault();
              const form = e.currentTarget;
              const token = new FormData(form).get('token');
              form.reset();
              setPending(true);
              setError('');
              try {
                await call('/api/sources/openai', {
                  method: 'POST',
                  body: JSON.stringify(
                    disconnect
                      ? { action: dialog }
                      : { action: dialog, token: typeof token === 'string' ? token.trim() : '' },
                  ),
                });
                await cache.invalidateQueries();
                reset();
              } catch (reason) {
                setError(reason instanceof SourcesError ? reason.message : 'Refresh Sources and try again.');
              } finally {
                setPending(false);
              }
            }}
          >
            {!disconnect && (
              <>
                <label className="block text-sm font-medium">
                  Advertiser API key
                  <Input
                    className="mt-2"
                    autoComplete="off"
                    type="password"
                    name="token"
                    required
                    minLength={12}
                    maxLength={4096}
                    placeholder="Paste your Ads Manager key"
                  />
                </label>
                <p className="text-sm text-muted-foreground">
                  Use a dedicated Ads key. OpenADS encrypts it on the server and only reads reports.{' '}
                  <a
                    className="inline-flex items-center gap-1 underline"
                    href="https://developers.openai.com/ads/api-overview"
                    target="_blank"
                    rel="noreferrer"
                  >
                    Setup guide <ExternalLink size={13} />
                  </a>
                </p>
                {!account && (
                  <p className="text-sm">
                    After connecting, assign this account in Projects. All workspace members can view reports.
                  </p>
                )}
              </>
            )}
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={pending} onClick={reset}>
                Cancel
              </Button>
              <Button type="submit" pending={pending} variant={disconnect ? 'destructive' : 'default'}>
                {title}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </SourceCard>
  );
}
