import { XManagement } from "./XManagement";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { CopyField } from "@/client/components/CopyField";
import { AppShell } from "@/client/layout/AppShell";
import { Alert, AlertDescription } from "@/client/components/ui/alert";
import { Button } from "@/client/components/ui/button";
import { Input } from "@/client/components/ui/input";
import { changeXAccounts, fetchXAccounts, SourcesError, type XAccountList } from "@/client/lib/sources";

const FIELDS = [
  ["consumerKey", "API Key (Consumer Key)"],
  ["consumerSecret", "API Key Secret (Consumer Secret)"],
  ["accessToken", "Access Token"],
  ["accessTokenSecret", "Access Token Secret"],
] as const;
type Action = Parameters<typeof changeXAccounts>[0];

const APPLICATION_DESCRIPTION = "I use OpenADS for read-only reporting on X ad accounts I manage or have permission to report on. It reads account and campaign details and analytics to show spend, impressions, and clicks by campaign.";
const TEXT_LINK = "font-medium text-foreground underline underline-offset-4";

function XLink({ href, children }: { href: string; children: string }) {
  return <a href={href} target="_blank" rel="noreferrer" className={TEXT_LINK}>{children}</a>;
}

function SetupChecklist() {
  return (
    <ol className="list-decimal space-y-4 pl-5 text-sm leading-relaxed text-muted-foreground marker:font-semibold marker:text-foreground [&_h3]:font-semibold [&_h3]:text-foreground">
      <li className="space-y-1 pl-1">
        <h3>Choose one X login</h3>
        <p>
          Sign in to X with the handle you’ll use for setup, then open the <XLink href="https://ads.x.com/account_select">X Ads account picker</XLink>.
          Select each ad account you want to report on and confirm you can view its paid campaigns.
          To switch, use the account name in the top right and choose <strong>Switch accounts</strong>.
        </p>
        <p>
          For a missing account, ask its admin to choose <strong>account name → Edit access to account → Add access</strong>,
          enter your handle, select <strong>Campaign analyst</strong>, and click <strong>Save changes</strong>.
        </p>
      </li>
      <li className="space-y-1 pl-1">
        <h3>Find your developer app ID</h3>
        <p>
          In the <XLink href="https://console.x.com/">X Developer Console</XLink>, sign in with the same handle,
          expand <strong>Apps</strong>, and open your app. If you need one, choose <strong>Create App</strong> and
          enter its name, description, and use case. Copy the <strong>App ID</strong> from the app details URL.
        </p>
      </li>
      <li className="space-y-2 pl-1">
        <h3>Request Standard Access and wait for approval</h3>
        <p>
          Use the <XLink href="https://docs.x.com/forms/ads-api-access">Ads API Access Form</XLink> to request <strong>Standard Access</strong>
          {" "}for that App ID. Adapt this description to your use case.
        </p>
        <CopyField label="Application description" value={APPLICATION_DESCRIPTION}
          className="[&_code]:font-sans [&_code]:whitespace-normal" />
        <Alert variant="warning" role="note">
          <AlertDescription className="text-foreground">
            <strong>Pause here until X approves Standard Access for this app.</strong> Return to step 4 once approved.
            If your app already has Standard Access, go straight to step 4.
          </AlertDescription>
        </Alert>
      </li>
      <li className="space-y-1 pl-1">
        <h3>Get the four values from the approved app</h3>
        <p>
          Return to <strong>Apps → your approved app → Keys and tokens</strong>. Use the app’s <strong>API Key</strong> and
          <strong> API Key Secret</strong>, also called the consumer key and secret.
        </p>
        <p>
          Generate the <strong>OAuth 1.0a Access Token</strong> and <strong>Access Token Secret</strong> for your X handle.
          Regenerate that pair if you made it before approval. X shows new values once. Store them securely.
          The Bearer Token and OAuth 2.0 Client ID and Secret are for other authentication methods.
        </p>
      </li>
    </ol>
  );
}

export function XAdsPage() {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: ["xAccounts"], queryFn: fetchXAccounts });
  const [picked, setPicked] = useState<string[] | null>(null);
  const [action, setAction] = useState<Action | null>(null);
  const [message, setMessage] = useState<{ text: string; error: boolean; action: Action } | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const accountsHeading = useRef<HTMLHeadingElement>(null);
  const data = query.data;
  const admin = data?.role === "admin";
  const selected = picked ?? data?.accounts.filter(account => account.selected).map(account => account.id) ?? [];
  const setupError = message?.action === "setup" && message.error ? message.text : null;

  useEffect(() => {
    if (message?.action === "setup" && !message.error) accountsHeading.current?.focus();
  }, [message]);

  async function save(kind: Action, body?: unknown) {
    setAction(kind);
    setMessage(null);
    try {
      const next = await changeXAccounts(kind, body);
      queryClient.setQueryData<XAccountList>(["xAccounts"], next);
      setPicked(null);
      setConfirmDisconnect(false);
      void Promise.all(["sources", "campaigns", "projects"].map(key => queryClient.invalidateQueries({ queryKey: [key] })));
      setMessage({
        text: { setup: "X Ads credentials saved. Choose the accounts to report on.", discover: "X Ads accounts refreshed.",
          accounts: "X Ads account selection saved.", disconnect: "X Ads disconnected." }[kind],
        error: false,
        action: kind,
      });
    } catch (error) {
      setMessage({ text: error instanceof SourcesError ? error.message : "The request did not complete.", error: true, action: kind });
    } finally {
      setAction(null);
    }
  }

  function saveCredentials(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const credentials = Object.fromEntries(FIELDS.map(([key]) => [key, String(values.get(key) ?? "").trim()]));
    form.reset();
    void save("setup", credentials);
  }

  const credentialSetup = admin && data.available ? (
    <div className="space-y-4">
      <h2 className="font-semibold">Legacy setup for existing apps</h2>
      <p className="text-sm">Saving these credentials replaces your current connection and disables X Ads tools.</p>
      <SetupChecklist />
      <form method="post" autoComplete="off" onSubmit={saveCredentials} className="space-y-3 border-t border-border pt-4">
        <h3 className="text-sm font-semibold">Save credentials and find your accounts</h3>
        <p className="text-sm text-muted-foreground">
          Paste the four values below and choose <strong>Save credentials and discover</strong>.
          A successful connection shows your ad accounts with their names and IDs on this page.
        </p>
        <fieldset disabled={action !== null} className="grid gap-3 sm:grid-cols-2">
          <legend className="sr-only">X Ads credentials</legend>
          {FIELDS.map(([key, label]) => (
            <label key={key} className="grid gap-1 text-sm font-medium">{label}
              <Input type="password" name={key} autoComplete="off" spellCheck={false} maxLength={512} required />
            </label>
          ))}
        </fieldset>
        <Button type="submit" disabled={action !== null} pending={action === "setup"} focusableWhenDisabled
          className="aria-disabled:opacity-50">
          Save credentials and discover
        </Button>
        {setupError ? <Alert variant="destructive"><AlertDescription>{setupError}</AlertDescription></Alert> : null}
      </form>
    </div>
  ) : null;

  return (
    <AppShell title="X Ads" actions={<Button variant="outline" nativeButton={false} render={<Link to="/sources" />}>Sources</Button>}>
      <div className="mx-auto max-w-3xl space-y-5 px-4 py-6">
        {data && !data.connection && <p className="text-sm text-muted-foreground">Connect X Ads to see campaign spend, impressions and clicks.</p>}
        {query.isPending ? <p role="status">Loading X Ads…</p> : null}
        {query.isError ? <p role="alert">X Ads accounts could not be loaded.</p> : null}
        {message && !setupError ? <Alert role={message.error ? "alert" : "status"} variant={message.error ? "destructive" : "info"}>
          <AlertDescription>{message.text}</AlertDescription>
        </Alert> : null}
        {data && !data.available ? <p role="status">The instance operator must configure the workspace encryption key.</p> : null}
        {data && !admin ? <p className="text-sm text-muted-foreground">A workspace admin manages credentials and account selection.</p> : null}
        {admin && data?.available && <XManagement data={data} />}
        {data?.connection ? (
          <section className="space-y-3 rounded-xl border border-border bg-card p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 ref={accountsHeading} tabIndex={-1} className="rounded-sm font-semibold">Ad accounts</h2>
              {admin ? <Button variant="outline" disabled={!data.available || action !== null}
                pending={action === "discover"} onClick={() => void save("discover")}>Refresh accounts</Button> : null}
            </div>
            {admin ? <p className="text-sm text-muted-foreground">
              Check the accounts you want in reports and save the selection. If an account is missing,
              check the X login’s access in Ads Manager, then refresh accounts here.
            </p> : null}
            {data.accounts.length ? (
              <fieldset disabled={!admin || action !== null} className="divide-y divide-border">
                <legend className="sr-only">Accounts to include in reports</legend>
                {data.accounts.map(account => {
                  const checked = selected.includes(account.id);
                  return (
                    <label key={account.id} className="flex items-center gap-3 py-2.5 text-sm">
                      <input type="checkbox" className="size-4 accent-primary" checked={checked}
                        disabled={(!checked && (!account.eligible || selected.length >= data.maxSelected))}
                        onChange={event => setPicked(event.target.checked ? [...selected, account.id] : selected.filter(id => id !== account.id))} />
                      <span className="min-w-0 break-words">{account.name ?? account.id}
                        <span className="ml-2 text-xs text-muted-foreground">{account.id}
                          {account.stale ? " · Access unconfirmed" : !account.eligible ? " · Unavailable" : ""}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </fieldset>
            ) : <p className="text-sm text-muted-foreground">X returned no ad accounts for this login.</p>}
            <div className="flex flex-wrap items-center gap-3">
              {admin ? <Button disabled={!picked || action !== null} pending={action === "accounts"} focusableWhenDisabled
                className="aria-disabled:opacity-50"
                onClick={() => void save("accounts", { accountIds: selected })}>Save account selection</Button> : null}
              <span className="text-xs text-muted-foreground">{selected.length} of {data.maxSelected} accounts selected</span>
            </div>
            {data.accounts.some(account => account.selected) ? <div className="space-y-2">
              <h3 className="text-sm font-semibold">{admin ? "Project assignments" : "Where to find selected accounts"}</h3>
              <p className="text-sm text-muted-foreground">
                Selected accounts appear in <strong>All projects</strong> in <strong>Overview</strong>.{" "}
                {admin
                  ? "Assign each account in Projects if you want it shown inside a specific project."
                  : "In a specific project, only accounts assigned to that project appear."}
              </p>
              {admin ? <Button variant="outline" nativeButton={false} render={<Link to="/projects" hash="accounts-heading" />}>
                Open Projects
              </Button> : null}
            </div> : null}
          </section>
        ) : null}
        {credentialSetup && (
          <details className="rounded-xl border border-border bg-card p-4">
            <summary className="cursor-pointer text-sm font-semibold">Advanced · Replace OAuth 1.0a credentials</summary>
            <div className="mt-4">{credentialSetup}</div>
          </details>
        )}
        {data?.connection && admin ? (
          <div className="flex flex-wrap items-center gap-3 text-sm">
            {confirmDisconnect ? (
              <>
                <span>Disconnecting removes the saved grant, account selection and project assignments for X Ads.</span>
                <Button variant="destructive" disabled={action !== null} pending={action === "disconnect"}
                  onClick={() => void save("disconnect")}>Confirm disconnect</Button>
                <Button variant="ghost" disabled={action !== null} onClick={() => setConfirmDisconnect(false)}>Cancel</Button>
              </>
            ) : <Button variant="outline" disabled={action !== null} onClick={() => setConfirmDisconnect(true)}>Disconnect</Button>}
          </div>
        ) : null}
      </div>
    </AppShell>
  );
}
