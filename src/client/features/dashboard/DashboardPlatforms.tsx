import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import { Layers, Plus } from "lucide-react";
import { useId } from "react";
import { PlatformMark } from "@/client/components/PlatformMark";
import { SegmentedToggle } from "@/client/components/SegmentedToggle";
import { buttonVariants } from "@/client/components/ui/button";
import { Skeleton } from "@/client/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/client/components/ui/tooltip";
import { formatExpiry } from "@/client/lib/meta";
import { canConnectXAds } from "@/client/lib/platforms";
import { PLATFORM_LABEL, type Platform, type Report, type Source } from "@/client/lib/report";
import { planSource, sourceViewer } from "@/client/lib/sourceAction";
import type { SourcesSummary } from "@/client/lib/sources";

function providerStatus(platform: Platform, source: Source | undefined, summary: SourcesSummary | undefined) {
  if (source) {
    const message = planSource(source, sourceViewer(summary, platform), formatExpiry).message;
    if (source.reconnectBy) return { color: "bg-warning", description: `Access expiring. ${message}` };
    if (source.status === "available") return { color: "bg-success", description: `Live. ${message}` };
    if (source.status === "unavailable") return { color: "bg-destructive", description: `Unavailable. ${message}` };
    return { color: "bg-muted-foreground/50", description: message };
  }

  // A filtered or pending report may have no result for this provider. Health
  // from the Sources API cannot tell us whether it returned campaign data.
  const connection = platform === "x" ? null : summary?.[platform]?.connection;
  if (connection && connection.status !== "active") {
    return { color: "bg-destructive", description: "Reconnect needed. A workspace admin can reconnect this provider in Sources." };
  }
  const meta = summary?.meta.connection;
  if (platform === "meta" && meta?.expiresSoon && meta.expiresAt) {
    return { color: "bg-warning", description: `Access expiring. Meta Ads access ends on ${formatExpiry(meta.expiresAt)}.` };
  }
  if (summary?.[platform]?.available === false) {
    return { color: "bg-warning", description: "Setup needs attention. Check this provider in Sources." };
  }
  return { color: "bg-muted-foreground/50", description: "Connected. Select this platform to check its report status." };
}

export function DashboardPlatforms({ choices, selected, report, sources, onChange }: {
  choices: Platform[] | null;
  selected: Platform | undefined;
  report: Report | undefined;
  sources: SourcesSummary | undefined;
  onChange: (platform: Platform | undefined) => void;
}) {
  const partialDescription = useId();
  if (choices === null) return <Skeleton aria-hidden className="h-7 w-32" />;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <SegmentedToggle<Platform | "all">
        aria-label="Platform"
        className="max-sm:[&>button]:px-2"
        items={[
          { value: "all", label: "All", icon: <Layers aria-hidden /> },
          ...choices.map((platform) => {
            const status = providerStatus(platform, report?.sources.find((source) => source.platform === platform), sources);
            return {
              value: platform,
              label: PLATFORM_LABEL[platform],
              icon: <PlatformMark platform={platform} decorative className="size-4 text-[9px]" />,
              indicator: <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", status.color)} />,
              description: status.description,
            };
          }),
        ]}
        value={selected ?? "all"}
        showLabels
        onChange={(value) => onChange(value === "all" ? undefined : value)}
      />
      {report?.status === "partial" ? (
        <Tooltip>
          <TooltipTrigger aria-describedby={partialDescription} className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
            <span aria-hidden className="size-1.5 rounded-full bg-warning" />
            Partial data
          </TooltipTrigger>
          <TooltipContent id={partialDescription} role="tooltip" keepMounted>
            At least one selected source did not report. Totals and campaign rows cover only the sources that reported.
          </TooltipContent>
        </Tooltip>
      ) : null}
      {sources?.workspace?.role === "admin" && sources.openai?.available && !sources.openai.connection ? (
        <Link to="/sources" hash="source-openai" className={buttonVariants({ size: "sm", variant: "outline" })}>
          <PlatformMark platform="openai" decorative className="size-4" />
          Connect OpenAI Ads
        </Link>
      ) : null}
      {canConnectXAds(sources) ? (
        <Link to="/sources/x" className={buttonVariants({ size: "sm", variant: "outline" })}>
          <Plus aria-hidden />
          Connect X Ads
        </Link>
      ) : null}
    </div>
  );
}
