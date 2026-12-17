import { X_PLACEMENT } from "../../lib/providers/types.ts";
// Dashboard source status copy and the viewer's recovery actions.
import { PLATFORM_LABEL, type Platform, type SetupIssue, type Source, type SourceDetail } from './report.ts';
import type { SourcesSummary } from './sources.ts';

export function xReportIssue(detail: SourceDetail | undefined): string | null {
  switch (detail) {
    case 'reconnect_required': return 'X rejected the saved grant. A workspace admin can verify access and replace the credentials in Sources.';
    case 'setup_required': return 'X Ads needs the workspace encryption key.';
    case 'no_accounts_selected': return 'Choose the X Ads accounts this workspace reports on.';
    case 'report_limit': return 'X Ads reached the report request limit. Choose fewer accounts or a shorter date range.';
    case 'timezone_unsupported': return 'X Ads requires whole-hour reporting boundaries. Check the selected account time zones.';
    case 'account_access_changed': return 'X Ads could not confirm access to a selected account. Check account access or update the selection in Sources.';
    case 'rate_limited': return 'X Ads reached its rate limit. Try again after the limit resets.';
    default: return null;
  }
}

/** What the viewer may do; null while the Sources summary is still loading. */
export interface Viewer {
  /** Workspace admin: may connect, reconnect and choose accounts. */
  admin: boolean;
  /** Instance admin for this platform: may open the setup wizard. */
  canSetUp: boolean;
}

export function sourceViewer(summary: SourcesSummary | undefined, platform: Platform): Viewer | null {
  if (!summary) return null;
  const admin = summary.workspace?.role === 'admin';
  return { admin, canSetUp: platform === 'x' || platform === 'openai' ? admin : summary[platform].canSetUp };
}

export type Action =
  | { kind: 'setup'; label: string; platform: Platform; issue?: SetupIssue }
  | { kind: 'accounts'; label: string; platform: Platform }
  | { kind: 'connect'; label: string; platform: Platform; expiresAt?: string }
  | { kind: 'retry'; label: string }
  | { kind: 'sources'; label: string };

interface SourcePlan {
  /** One sentence, plain copy. */
  message: string;
  /** At most one primary (green) action. */
  primary: Action | null;
  /** A quiet link or button; never a duplicate of the primary. */
  secondary: Action | null;
}

const isoDay = (iso: string) => iso.slice(0, 10);

export function planSource(source: Source, viewer: Viewer | null, formatDate: (iso: string) => string = isoDay): SourcePlan {
  const platform = source.platform;
  const name = PLATFORM_LABEL[platform];
  const viewSources: Action = { kind: 'sources', label: 'View Sources' };
  // Members (and viewers whose role is not known yet) get a pointer, never a button.
  const adminOnly = (message: string, memberMessage: string, allowed: boolean, action: Action): SourcePlan =>
    allowed ? { message, primary: action, secondary: null } : { message: memberMessage, primary: null, secondary: viewSources };

  if (platform === 'openai') return {message: source.status === 'available' ? 'OpenAI Ads returned campaign metrics.' : 'Check the Advertiser API key in Sources.',primary:null,secondary:viewSources};
  if (platform === 'x') {
    const message = xReportIssue(source.detail);
    if (message) return { message, primary: null, secondary: viewSources };
    if (source.status === 'available') return {
      message: `X Ads returned campaign figures for the ${X_PLACEMENT} placement.`, primary: null, secondary: viewSources,
    };
  }
  switch (source.detail) {
    case 'not_connected':
      return adminOnly(`${name} isn't connected yet, so its figures show —.`,
        `${name} isn't connected yet. Ask an admin to connect ${name}.`,
        !!viewer?.admin, { kind: 'connect', label: `Connect ${name}`, platform });
    case 'no_accounts_selected':
      return adminOnly(`${name} is connected, but no ad account is chosen, so its figures show —.`,
        `No ${name} ad account is chosen yet. Ask an admin to choose one.`,
        !!viewer?.admin, { kind: 'accounts', label: 'Choose accounts', platform });
    case 'reconnect_required':
      return adminOnly(`${name} access was revoked or expired, so its figures show —.`,
        `${name} access was revoked or expired. Ask an admin to reconnect ${name}.`,
        !!viewer?.admin, { kind: 'connect', label: `Reconnect ${name}`, platform });
    case 'setup_required':
      return adminOnly(`${name} setup needs attention, so its figures show —.`,
        `${name} setup needs attention. Ask an admin to fix the ${name} setup.`,
        !!viewer?.canSetUp, { kind: 'setup', label: 'Fix setup', platform, ...(source.setupIssue ? { issue: source.setupIssue } : {}) });
  }
  switch (source.status) {
    case 'available':
      if (source.reconnectBy) {
        const date = formatDate(source.reconnectBy);
        return viewer?.admin
          ? { message: `${name} access ends on ${date}.`, primary: { kind: 'connect', label: `Reconnect before ${date}`, platform, expiresAt: source.reconnectBy }, secondary: null }
          : { message: `${name} access ends on ${date}. Ask an admin to reconnect it.`, primary: null, secondary: { kind: 'sources', label: 'Manage in Sources' } };
      }
      return { message: `${name} returned a complete report for this date range.`, primary: null, secondary: { kind: 'sources', label: 'Manage in Sources' } };
    case 'not_configured':
      return adminOnly(`${name} isn't set up on this instance yet, so its figures show —.`,
        `${name} isn't set up on this instance yet. Ask an admin to set up ${name}.`,
        !!viewer?.canSetUp, { kind: 'setup', label: `Set up ${name}`, platform });
    case 'unavailable':
      return { message: `${name} didn't return a complete report, so its figures show —.`, primary: null, secondary: { kind: 'retry', label: 'Retry' } };
  }
}
