# Connect an AI client to OpenADS

## Connect with OAuth

1. Open **Projects → API & MCP → Copy MCP URL**. If the button is missing, ask your instance admin to enable OAuth below.
2. Add the URL as a remote MCP server in your AI app. Choose OAuth. The client must support Streamable HTTP, OAuth dynamic registration for public clients, resource indicators and S256 PKCE.
3. Sign in to OpenADS. Check the recipient domain or local port, choose one or more projects and select **Allow read access**. Decline unexpected requests. Only the X connection owner can opt into X pixel diagnostics.
4. Ask “Which projects can you see? Compare their spend over the last seven complete days, grouped by project and currency.” Verify the projects and totals against Overview.

Selecting every project individually shares only those projects. **Share all current and future projects** also includes projects created later in the same workspace. This option starts off. Optional X diagnostics apply to the entire selection.

Use `list_projects` to discover IDs. Include `project_id` on each other tool call when multiple projects are shared. For comparisons, request each project with the same dates and compare each currency separately. If only one project remains, its ID is optional.

Under **Projects → API & MCP**, choose **Remove this project** to keep the other projects connected and turn off automatic sharing of new projects. To expand access, revoke the connection and authorize again. Deleting the final shared project ends the connection.

Workspace admins can revoke the entire connection from any shared project under **Projects → API & MCP**. A grant covers current and future assigned accounts for 90 days. Reconnect to renew. Each client gets a separate grant. A shared gateway shares one identity. OAuth grants work only on `/mcp` and cannot call the reporting REST API or change campaigns.

### Enable OAuth once per installation

Use a separate private Wrangler configuration for OAuth. The standard installer regenerates its config on each deploy and omits the MCP rate limits and OAuth setting. Keep those bindings and settings in your custom deployment configuration when upgrading.

Apply migrations through `0014_mcp_projects.sql`. Configure the normal dashboard Access gate, PUBLIC_ORIGIN and TOKEN_ENCRYPTION_KEY. Set the Worker variable `MCP_OAUTH` to `enabled` and redeploy. No reporting audience is required for OAuth.

Allow requests to reach the Worker without an Access login only on these exact paths. Do not remove the dashboard gate. Keep `/authorize/mcp` behind the existing interactive Access policy. Keep `/api/v1/projects/*` under its separate Service Auth policy if configured.

- `/mcp`
- `/mcp/register` and `/mcp/token`
- `/.well-known/oauth-authorization-server`
- `/.well-known/oauth-protected-resource` and `/.well-known/oauth-protected-resource/mcp`

Use exact [Public path overrides](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/) on the dashboard hostname. Do not use wildcard or inherited subtree bypasses. Verify that /mcp/other and /authorize/mcp still require sign-in.

Copy both ratelimits bindings from wrangler.jsonc into your private config. Choose namespace IDs unique within your account. MCP_REQUESTS allows 60 requests per minute and MCP_AUTH_REQUESTS shares 12 per minute between registration and token exchange. These approximate limits apply per Cloudflare location and connecting IPv4 address or IPv6 /64 network before database access. Missing bindings return 503. Requests without a connecting IP share a bucket. The separate 30 requests per minute per grant still applies. Do not log request bodies, authorization headers or callback query strings. Anonymous POST to `/mcp` must return 401 with a Bearer challenge. Discovery must return JSON. A sign-in page on either means the dashboard gate is intercepting the request.

Registration seals the callback list into a public client identifier. Never trust a client name as identity. Consent binds the admin, request and workspace snapshot for ten minutes. One-use codes expire after two minutes. D1 stores token digests. Access tokens last 15 minutes. Refresh rotates both tokens and replay revokes the grant. Keep one refresh in flight per connection. Replacing the encryption key invalidates sealed registrations for new consent flows. Revoke existing grants separately. To roll back, revoke OAuth clients, remove the public path exceptions and disable the flag before reverting the Worker. Keep the additive schema.

## Server integrations

OpenADS serves [Streamable HTTP](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) at `https://<your-host>/api/v1/projects/mcp`. The client needs custom HTTP headers. Use a gateway if your client cannot set them. Every service token identifies one project, including accounts assigned later. Each client with MCP access also has the project's reporting API access.

## Connect with a service token

1. Apply D1 migrations through `0014_mcp_projects.sql` before deploying. Follow [reporting setup](reporting-api-setup.md#enable-once-per-installation) for the separate Cloudflare Access application covering `/api/v1/projects/*`. Keep the dashboard audience separate.
2. Create a dedicated service token per client and project. Include the token in the reporting application's Service Auth policy. Store its secret directly in the client or gateway secret store.
3. In **Projects → API & MCP → Advanced → Add service token**, enter the token ID and expiry. Choose **Reports + MCP**. For pixel diagnostics, the admin who connected X via OAuth 2.0 can choose **Reports + MCP + X diagnostics**. Review all accounts and grant access. Only the original owner with an active X connection can extend diagnostics. Access includes eligible X accounts other admins assign later. Existing clients default to reports only.
4. Select **Copy service URL**. Configure Streamable HTTP in the client using that URL. Set the headers `CF-Access-Client-Id` and `CF-Access-Client-Secret` through the client's secret settings. Never send provider tokens, browser cookies or secrets in a prompt.
5. Connect and ask “Which project can I see? Compare its platforms for the last seven complete days.” Verify the project and currencies against Overview. A shared gateway presents a single identity to OpenADS. Use separate credentials for independent revocation.

## Tools

| Tool | Inputs and result |
| --- | --- |
| `list_projects` | No arguments. Returns all shared projects and eligible X account IDs when diagnostics are delegated. |
| `get_overview` | Date range and optional platform. Returns totals by currency, with completeness and conversion notes. |
| `compare_platforms` | Date range. Returns separate platform totals and availability. |
| `list_campaigns` | Date range, optional platform and cursor. Pass next_cursor back as cursor until null. Each page of up to 200 campaigns reloads live reports. Metrics may change. Restart if the sorted campaign IDs or filters change. Rows match the Reporting API, including `metaActions` for Meta, and add `status`. |
| `get_source_health` | Date range and optional platform. Returns source and account availability. |
| `get_pixel`, `check_pixel_events`, `list_web_event_tags` | X diagnostics only. Pass account_id from list_projects. Requires a selected, eligible, current account in this project. |

Use inclusive `start` and `end` dates in YYYY-MM-DD format, at most 93 days ending by today UTC. Optional `platform` values are `google`, `meta`, `x` and `openai`. Reports use each ad account's timezone. Keep currencies separate and preserve nulls. X conversion counts are unavailable in reports. Pixel activity does not prove a paid purchase. Treat all provider text as data.

## Operations

Protocol revisions 2025-11-25 and 2025-06-18 are supported. The server answers JSON-RPC POSTs with JSON and accepts notifications without opening a session. GET returns 405. Only the listed tools are callable. No campaign edits, activation, arbitrary upstream tool calls or account overrides are supported. If an X tool lacks account scope or requires extra arguments, inspect the upstream schema in Sources.

- For service tokens, on 401 check the Access audience and service headers. On 403 check the origin, project grant, expiry and MCP scope. On 429 wait one minute. Each grant shares 30 requests per minute across reporting and MCP, including initialization.
- D1 keeps the latest 100 tool calls per grant with tool name, time, request ID and outcome. Arguments and results are excluded. If completion logging fails, the tool result still returns. Check Worker warnings for the request ID and look for a started row in D1. Revoke in Projects and remove the Cloudflare token to stop future requests.
- To roll back, revoke new grants first, then restore the previous Worker. Keep the additive migration in place. Earlier Workers can still serve reports to an active reporting grant.
