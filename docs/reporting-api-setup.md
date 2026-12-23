# Connect a reporting client

Use this optional API to read campaign reports from a server. Dashboard users can skip setup. Each client gets access to **one project, including accounts assigned later**. Create a separate project if you want to share a smaller set of accounts.

For AI clients follow the [MCP guide](mcp.md). Existing report grants keep their original permissions.

## Before you start

1. As an OpenADS admin, open **Projects → API & MCP** next to the project you want to share.
2. Select **View accounts** and check the scope. A project with no selected accounts returns an empty report.
3. If you see **Reporting API is off**, copy the setup steps for the Cloudflare operator. If you see **Connect client**, skip to [Connect client](#connect-client).

## Enable once per installation

**Copy setup steps** includes the installation's public host, exact path, setting name and this guide. A self-hoster can carry out the same steps directly.

1. In Cloudflare Access create a dedicated [service token](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/) for this client and project. Save the Client ID and one-time Client Secret directly in the consuming system's secret store. Give the OpenADS admin only the ID and token expiry.
2. Create a separate self-hosted [path application](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/app-paths/) for `<your-host>/api/v1/projects/*`. Set **Service Auth** and include only the named token. Leave the existing host-wide human application unchanged. Never add a Bypass policy.
3. Put the new application's audience in the `ACCESS_REPORT_AUDIENCE` setting in `deploy/.env.cloudflare`. Keep the original audience unchanged. Deploy with the regular installer. Verify the dashboard still works and anonymous report requests are denied at Access.
4. Return to **Projects → API & MCP**. The installer checks the anonymous response. Seeing **Connect client** means the local configuration is enabled. Verify the policy and the audience together by running a client request after you grant access.

For another client, create a new token and authorize it in the existing Service Auth policy. Skip the application and deploy steps. Use one token per client and project to allow independent revocation. A client reading multiple projects keeps separate credentials for each.

## Connect client

1. Choose **Connect client**. Enter a recognizable name and the Client ID ending in `.access`. Keep the Client Secret on the receiving server.
2. Set an expiry date. The grant ends at midnight UTC at the start of that date. Cloudflare can expire the token earlier.
3. Review the project and accounts. Select **Grant read access** to allow campaign reporting. This gives no permission to edit campaigns or settings.
4. Copy the report URL and run the [test command](#test-command-for-the-receiving-engineer) on the receiving server. Select **Check result** to refresh the last request. Requests rejected by Cloudflare never reach OpenADS.

## Troubleshooting

| Result | Next step |
| --- | --- |
| Login HTML, redirect or Access denial | Check the application path, Service Auth policy and both headers. |
| 401 | Verify the report audience and service token identity. |
| 404 | Check the project URL, grant expiry and revocation status. |
| 200 with no rows | Check account assignments and the requested dates. |
| Partial or unavailable | Keep prior data for affected providers and inspect Sources. |
| 429 | Wait for the Retry-After interval before trying again. |

See the [report format and status codes](reporting-api-proposal.md#client-contract) before importing reports.

## Manage access

- **Extend** changes the OpenADS expiry for an active grant. Cloudflare token expiry is independent.
- **Rotate** creates a replacement grant. Test the new token from the receiving server before revoking the old grant.
- **Revoke** stops new requests. Remove the token from Cloudflare too. Clients retain any reports they already downloaded.
- Moving an account changes which clients can read its reports. Review client names before confirming. Deleting the project removes its grants.

## Test command for the receiving engineer

The admin shares the report URL and this template. The operator provisions the credentials separately. Use Bash with tracing disabled. Set `OPENADS_REPORT_URL` to the copied HTTPS URL after checking its host. Load `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET` from the client secret store as single-line values. Send both headers on every request.

```bash
set +x
: "${OPENADS_REPORT_URL:?Set the verified report URL}"
: "${CF_ACCESS_CLIENT_ID:?Load the client ID}"
: "${CF_ACCESS_CLIENT_SECRET:?Load the client secret}"
printf '%s\n' "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID" "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET" |
  curl -q --proto '=https' --header @- --silent --show-error --max-time 60 \
    --output /dev/null --write-out 'HTTP %{http_code} %{content_type}\n' --url "$OPENADS_REPORT_URL"
```

Expect HTTP 200 and JSON. Select **Check result** for the actual report status. This connectivity test discards the response body. A consuming application must inspect the JSON before importing data.
