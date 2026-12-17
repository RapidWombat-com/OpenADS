import { PLATFORMS } from '../../lib/providers/types.ts';
import type { Platform, Source } from './report.ts';
import type { SourcesSummary } from './sources.ts';

export { PLATFORMS as ALL_PLATFORMS } from '../../lib/providers/types.ts';

export interface PlatformScopeInput {
  /** Projects loaded (or failed) and the remembered project restored. */
  resolved: boolean;
  /** A project or account filter applies. */
  scoped: boolean;
  /** Projects could not be loaded: a scoped view learns its platforms from the report. */
  projectsFailed?: boolean;
  /** Accounts the report covers (project × platform filter × account filter). */
  accounts: readonly { platform: Platform }[];
  /** The platform filter in the URL. */
  filter: Platform | undefined;
  /** Platforms listed by the loaded report, or null before it arrives. */
  reported: readonly Platform[] | null;
}

/** Platforms for the KPI conversion lines; null while the report scope is unknown. */
export function reportPlatforms(input: PlatformScopeInput): Platform[] | null {
  if (!input.resolved) return null;
  const has = (accounts: readonly { platform: Platform }[], platform: Platform) => !input.scoped || input.projectsFailed
    || accounts.some(account => account.platform === platform);
  const wanted = PLATFORMS.filter(platform => (!input.filter || input.filter === platform) && has(input.accounts, platform));
  const reported = input.reported;
  if (reported) return wanted.filter(platform => reported.includes(platform));
  // Before the report: the scope's platforms are known, unless projects failed for a scoped view.
  return input.scoped && input.projectsFailed ? null : wanted.filter(platform =>
    (platform !== 'x' && platform !== 'openai') || input.filter === platform || input.accounts.some(account => account.platform === platform));
}

/** Choices come from the whole project's selected accounts, across platform and account filters. */
export function selectablePlatforms({ projectAccounts, scoped, sources, reported }: {
  /** Undefined when projects failed; an empty list is a known empty scope. */
  projectAccounts?: readonly { platform: Platform }[];
  scoped: boolean;
  sources?: SourcesSummary;
  reported?: readonly Source[];
}): Platform[] {
  if (projectAccounts) return PLATFORMS.filter(platform => projectAccounts.some(account => account.platform === platform));
  return PLATFORMS.filter(platform => {
    if (!scoped && sources?.[platform]?.connection?.selectedAccounts) return true;
    const source = reported?.find(item => item.platform === platform);
    // If projects failed, report results are the only evidence of scoped accounts.
    return source?.status === 'available' || (scoped && source?.status === 'unavailable') || Boolean(source?.accounts?.length);
  });
}

export function canConnectXAds(sources: SourcesSummary | undefined): boolean {
  return sources?.workspace?.role === 'admin' && sources.x?.available === true && sources.x.connection === null;
}
