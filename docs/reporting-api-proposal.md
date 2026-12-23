# Project reporting API for OpenADS v0.2.0

**Available since v0.2.0.** A self-hosting operator can grant a reporting client read access to one project. The feature starts disabled. Existing installations require no new settings until an operator opts in.

## Operator experience

[Connect a reporting client](reporting-api-setup.md) defines the Projects panel, first installation, subsequent clients, verification, rotation and revocation. The `ACCESS_REPORT_AUDIENCE` must differ from the interactive audience. When absent, the Worker returns 404 on report routes. Invalid configuration fails closed. Keep grant management under the human application, outside `/api/v1/projects/*`, with admin and same-origin checks.


## Client contract

`GET /api/v1/projects/{projectId}/campaigns?start=2026-09-01&end=2026-09-07`

Send the Cloudflare Access client ID and secret in `CF-Access-Client-Id` and `CF-Access-Client-Secret` respectively over HTTPS. Disable redirects. Treat a login redirect or an HTML response as failed authentication. Never put credentials in the URL.

- Require one project UUID and an inclusive range of 1–93 calendar days. Apply each account's reporting timezone. Expose that timezone and whether the range includes an unfinished day.
- Allow one optional `platform` from the installed providers. Reject duplicate, unknown and conflicting parameters. No implicit all-project or unassigned scope.
- Return JSON with `schemaVersion`, `projectId`, `start`, `end`, `generatedAt`, `status`, `sources` and `campaigns`. One campaign row represents the requested interval. Clients needing daily data request individual dates. Do not divide interval totals into daily estimates.
- Each row carries platform, account ID, campaign ID, name, currency, spend in integer minor units, impressions, clicks and nullable platform conversions. Meta rows add `metaActions` with website registrations and purchases. Identify rows by project, platform, account, campaign and date range. Keep currencies separate and conversions platform-specific. Consumers must tolerate new platform values and additional fields.
- Report source status, sanitized reason, account coverage and freshness separately. Never expose credentials, membership emails, configuration, raw upstream errors or unrelated accounts. Set `Cache-Control: private, no-store`.

| HTTP | Meaning and client action |
| --- | --- |
| 200 | Complete, partial or empty. Replace only complete source slices. An empty project has no selected reportable accounts. |
| 400 / 405 | Fix parameters or use GET. Reject writes before invoking providers. |
| 401 / 403 | Check the service credential and Access policy. Do not retry automatically. |
| 404 | Unknown project or missing, expired or revoked grant. Return the same body for both. |
| 429 / 503 | Respect Retry-After and retry with bounded backoff. Preserve prior data. |

For a partial report, include successful sources and failure reasons for the others. If all requested configured sources fail, return 503 with source statuses. A reconnect requirement needs operator action. Missing data must never overwrite a prior value with zero.

## Authorization boundary

1. Configure a separate Access application for the versioned report path with a distinct audience and a Service Auth policy limited to named tokens. Keep the existing human Access policy for the UI and internal API.
2. Share signature verification in `src/lib/access.ts`. Check the expected issuer, route-specific audience, RS256 signature, issued time and expiry. For the service route require an application JWT with an empty subject and a nonempty signed `common_name`. Match that client ID against an active grant. Never trust raw identity headers. See [Cloudflare application tokens](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/application-token/).
3. Store grants in D1 with a label, a unique client ID, workspace and project composite foreign key, expiry and revocation time. Never store the Cloudflare client secret. Only a workspace admin can provision, list or revoke grants in that workspace. Rotate by allowing an overlapping second grant, checking it, then revoking the first in OpenADS and Cloudflare.
4. Check the grant on every request before querying providers. Resolve selected accounts from current project membership. A moved account leaves scope on the next request. Project deletion cascades grants. Reject cross-workspace access. An empty scope must never become an unrestricted query.
5. Keep service principals out of user sessions, OAuth, account discovery, source setup, campaign detail and admin routes. Preserve the existing email and subject checks for humans. Rate-limit per client, log only request IDs, duration and sanitized status, and never cache reports publicly.

## Implementation and release checks

Extract workspace-scoped reporting from the email-based session lookup in `src/lib/api.ts`. Have human and service authorization independently produce a server-resolved report context. Reuse project selection in `src/lib/projects.ts`, provider loaders, deadlines and the shared fetch budget in `src/lib/app-report.ts`. Serialize an explicit v1 field allowlist separately from the dashboard response. Read-only reporting permits existing internal connection-health bookkeeping. It grants no ability to change ads or configuration.

Before release, publish OpenAPI and operator setup instructions. Verify the following in a test instance.

- Disabled instance, wrong audience, expired token, forged identity header, revoked grant and human token on service route all fail before provider calls. Service JWTs cannot open the UI or mutate settings.
- Two projects in different workspaces, reassignment, deletion, empty selection and an unassigned account demonstrate scope isolation.
- Compare dashboard and API totals for identical dates. Cover mixed currencies, daylight saving changes, null conversions, partial outages and exhausted provider budgets.
- Run unit, build and Worker integration checks. Verify a real scoped Access request and revocation without recording credentials. Disable grants and remove the path policy to roll back after disabling the service route.

## Operator acceptance checks

1. Upgrade with no report setting. Verify default behavior at the Worker and that anonymous visitors remain blocked at the edge. Enable with a distinct audience and require the deployment probe to distinguish an Access denial from a Worker rejection. A bypass that reaches the Worker fails verification even if the Worker rejects the request.
2. Walk a new self-hoster through the guide using only the panel and linked instructions. Have a second operator add another client without redeploying. Check keyboard navigation, narrow screens, copy feedback and recovery after a reload.
3. Prove a misplaced secret never reaches the network from the form. Reject malformed IDs server-side without logging bodies. Confirm an ordinary member cannot list grants or call management endpoints.
4. Test a genuine scoped request, a different project and a human-only route. Verify independent access and provider statuses during a partial outage. Check that unauthenticated requests cannot update last-used timestamps.
5. Rotate without downtime. Revoke while the Cloudflare token remains valid and verify denial on the next request. Test project deletion and account moves with active clients.
