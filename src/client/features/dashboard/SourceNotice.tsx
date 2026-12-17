import { X_PLACEMENT } from "@/lib/providers/types";
import { Link } from "@tanstack/react-router";
import { ExternalLink, Info, TriangleAlert } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/client/components/ui/alert";
import { Button } from "@/client/components/ui/button";
import { useGoogleConnect } from "@/client/features/sources/useGoogleConnect";
import { useMetaConnect } from "@/client/features/sources/useMetaConnect";
import { formatExpiry } from "@/client/lib/meta";
import { PLATFORM_LABEL, type Platform, type Report, type Source } from "@/client/lib/report";
import { planSource, sourceViewer, xReportIssue, type Viewer } from "@/client/lib/sourceAction";
import { SourcesError, type SourcesSummary } from "@/client/lib/sources";

export const SOURCE_PATHS = {
  google: { accounts: "/sources/google/accounts", setup: "/sources/google/setup" },
  meta: { accounts: "/sources/meta/accounts", setup: "/sources/meta/setup" },
  openai: { accounts: "/sources", setup: "/sources" },
  x: { accounts: "/sources/x", setup: "/sources/x" },
} as const;

/**
 * One actionable notice per source that could not report for a reason the
 * workspace can fix (expired access, not connected, no accounts, setup), plus a
 * warning when Meta's access ends within 7 days. Shown alongside other sources'
 * figures; the empty dashboard has its own call to action.
 */
export function SourceNotice({ report, sources }: { report: Report; sources: SourcesSummary | undefined }) {
  return (
    <>
      {report.sources.map((source) => (
        <PlatformNotice key={source.platform} source={source} viewer={sourceViewer(sources, source.platform)} />
      ))}
    </>
  );
}

function PlatformNotice({ source, viewer }: { source: Source; viewer: Viewer | null }) {
  const platform = source.platform;
  const name = PLATFORM_LABEL[platform];
  if (platform === "openai") return source.status === "available" ? null : (
    <Alert variant="warning">
      <TriangleAlert aria-hidden /><AlertTitle>OpenAI Ads unavailable</AlertTitle>
      <AlertDescription>{source.detail === "reconnect_required" ? "Reconnect your Advertiser API key." : "Check the account and retry the report."} <Link className="underline" to="/sources">View Sources</Link></AlertDescription>
    </Alert>
  );
  if (platform === "x") {
    const text = source.status === "available"
      ? `X Ads covers the ${X_PLACEMENT} placement. Its clicks include engagements. Campaign drill-down and conversions are unavailable.`
      : xReportIssue(source.detail);
    if (!text) return null;
    return (
      <Alert variant={source.status === "available" ? "info" : "warning"}>
        <Info aria-hidden />
        <AlertTitle>X Ads</AlertTitle>
        <AlertDescription>{text}</AlertDescription>
        {viewer?.admin && (source.detail === "setup_required" || source.detail === "reconnect_required"
          || source.detail === "no_accounts_selected" || source.detail === "account_access_changed") ? (
          <div className="col-start-2">
            <Button size="sm" variant="outline" nativeButton={false} render={<Link to="/sources/x" />}>Manage X Ads</Button>
          </div>
        ) : null}
      </Alert>
    );
  }
  const action = planSource(source, viewer).primary;
  if (source.reconnectBy && source.status === "available") {
    return <ReconnectNotice platform={platform} expiresAt={source.reconnectBy} canReconnect={action?.kind === "connect"} />;
  }
  if (!source.detail) return null;
  if (source.detail === "reconnect_required") {
    return <ReconnectNotice platform={platform} canReconnect={action?.kind === "connect"} />;
  }
  if (source.detail === "setup_required") {
    return (
      <Alert variant="warning">
        <TriangleAlert aria-hidden />
        <AlertTitle>{name} setup needs attention</AlertTitle>
        <AlertDescription>
          {platform === "google"
            ? "Google refused this instance's Google Cloud setup (OAuth client, API or access level),"
            : "This instance's Meta app (App ID and App Secret) is missing or not usable,"}{" "}
          so {name} figures show — instead of zero. An instance admin can fix this in setup.
        </AlertDescription>
        {action?.kind === "setup" ? <div className="col-start-2 mt-2">
          <Button
            size="sm"
            nativeButton={false}
            render={<Link to={SOURCE_PATHS[platform].setup} search={source.setupIssue ? { error: source.setupIssue } : {}} />}
          >
            Open {name} setup
          </Button>
        </div> : null}
      </Alert>
    );
  }
  const choose = source.detail === "no_accounts_selected";
  return (
    <Alert variant="info">
      <Info aria-hidden />
      <AlertTitle>{choose ? `No ${name} account selected` : `${name} is not connected`}</AlertTitle>
      <AlertDescription>
        {choose ? `A workspace admin can choose the ${name} accounts this workspace reports on.`
          : `A workspace admin can connect ${name} to add its campaigns to this report.`}
      </AlertDescription>
      {action?.kind === "accounts" ? (
        <div className="col-start-2 mt-2">
          <Button size="sm" variant="outline" nativeButton={false} render={<Link to={SOURCE_PATHS[platform].accounts} />}>
            {action.label}
          </Button>
        </div>
      ) : null}
      {action?.kind === "connect" ? <ProviderConsent platform={platform} /> : null}
    </Alert>
  );
}

function ReconnectNotice({ platform, expiresAt, canReconnect }: {
  platform: Exclude<Platform, "x" | "openai">;
  expiresAt?: string;
  canReconnect: boolean;
}) {
  const name = PLATFORM_LABEL[platform];
  return (
    <Alert variant={expiresAt ? "warning" : "destructive"}>
      <TriangleAlert aria-hidden />
      <AlertTitle>{expiresAt ? `${name} access ends on ${formatExpiry(expiresAt)}` : `${name} access expired`}</AlertTitle>
      <AlertDescription>
        {expiresAt
          ? `Meta's long-lived access lasts about 60 days. A workspace admin reconnects once to keep ${name} in this report.`
          : `${platform === "google" ? "Google" : "Meta"} no longer accepts OpenADS's access (it was revoked or expired). ${name} figures show — instead of zero until a workspace admin reconnects it.`}
      </AlertDescription>
      {canReconnect ? <ProviderConsent platform={platform} reconnect /> : null}
    </Alert>
  );
}

function ProviderConsent({ platform, reconnect = false }: { platform: Exclude<Platform, "x" | "openai">; reconnect?: boolean }) {
  const google = useGoogleConnect();
  const meta = useMetaConnect();
  const connect = platform === "google" ? google : meta;
  const opening = connect.isPending || connect.isSuccess;
  const provider = platform === "google" ? "Google" : "Facebook";
  return (
    <div className="col-start-2 mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">
      <Button size="sm" pending={opening} onClick={() => connect.mutate()}>
        {opening ? null : <ExternalLink aria-hidden />}
        {opening ? `Opening ${provider}…` : `${reconnect ? "Reconnect" : "Connect"} ${PLATFORM_LABEL[platform]}`}
      </Button>
      {connect.isError ? (
        <span role="status" className="text-sm text-destructive">
          {connect.error instanceof SourcesError ? connect.error.message : "That did not start. Try again."}
        </span>
      ) : null}
    </div>
  );
}
