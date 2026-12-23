# Set up X Ads in OpenADS

## Connect with OAuth 2.0

1. Deploy with D1 migration `0011_x_oauth.sql`. Keep your existing `TOKEN_ENCRYPTION_KEY` and configure the exact HTTPS `PUBLIC_ORIGIN`. In **Sources → X Ads → Developer setup**, copy the callback URL.
2. In [X Developer Console](https://console.x.com/), use a dedicated Production app connected to an Ads plan. Choose Native App, Read and write, the exact callback `https://<your-host>/api/oauth/x/callback` and your website URL. Avoid sharing the app with another OAuth client. Signing in elsewhere can invalidate tokens.
3. Set the Worker secret binding `X_OAUTH_CLIENT_ID` to the OAuth 2.0 Client ID. A numeric app ID, bearer token or client secret will not work. Keep the start and callback endpoints behind Cloudflare Access.
4. As workspace admin, choose **Upgrade to OAuth 2.0** for an existing OAuth 1.0a connection or **Connect with X** for a new connection. Keep the existing connection in place. Approve Ads read and write, offline access and media. Use the same browser and Access identity within ten minutes. OpenADS verifies access to every selected account before saving a replacement. A new login can invalidate an old token at X even if local discovery fails.
5. Save the account selection, check **Overview → X Ads** and assign accounts in **Projects**. To verify management, choose **Load X tools → list_ads_accounts → Run query**. Compare the result with Ads Manager before making changes.

## Management boundary

The connecting admin can search the live [X MCP catalog](https://docs.x.com/x-ads-api/mcp), inspect input schemas and submit JSON. Omit `account_id`. OpenADS adds the selected account for scoped tools. Global tools, including account discovery, can return information for the entire X login. Handle lead exports and upload URLs as sensitive data.

The local catalog recognizes 101 names. X controls availability. Unknown tools are ignored. Fifteen actions are disabled, including activation, promotion, live targeting edits and the interactive upload box. Campaign and line-item creation produces drafts. Updates accept only an ID to pause. Other writes require a separate confirmation and can immediately change or delete data. If a response is lost, check X before retrying. Requests are limited to 8 MB, responses to 2 MB, and each management session to 25 seconds. Large uploads and downloads may require Ads Manager.

Disconnect removes the local grant and assignments. Revoke app access separately in X. For rollback, an older Worker cannot read OAuth 2.0 grants. Restore a compatible grant before downgrading. Keep the additive migration and encryption key.

## Optional purchase conversions

The Worker exports an `XConversions` entrypoint so another Worker in your Cloudflare account can report paid purchases to X. It has no HTTP route and is unavailable to the dashboard, Reporting API and MCP. It sends nothing until `X_CAPI_MODE` is `send` and every setting below is present.

| Worker variable | Value |
| --- | --- |
| `X_CAPI_MODE` | `send` to enable. Any other value disables delivery. |
| `X_CAPI_PROJECT`, `X_CAPI_ACCOUNT` | OpenADS project ID and the selected X ad account assigned to it. |
| `X_CAPI_PIXEL`, `X_CAPI_EVENT` | X pixel ID and conversion event ID. |
| `X_CAPI_OWNER` | Email of the admin who connected X with OAuth 2.0. |

Add a [service binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/rpc/) with `"entrypoint": "XConversions"` to the calling Worker, then call `purchase({ project, account, pixel, event, checkout, emailHash, cents, paidAt })`. The first four values must match the settings. `checkout` is a live Stripe Checkout session ID, `emailHash` a lowercase hex SHA-256 of the email, `cents` the amount in US cents and `paidAt` a Unix time in seconds from the last 167 hours. The call returns `true` only when X confirms one processed conversion.

## Legacy OAuth 1.0a reporting

Only use the following section for existing apps with legacy access. [X schedules retirement for March 31, 2027](https://docs.x.com/x-ads-api/fundamentals/making-authenticated-requests). Expand **Advanced · Replace OAuth 1.0a credentials** in Sources. Saving legacy credentials replaces OAuth 2.0 and disables management.

## 1. Choose the X login and check its ad accounts

1. Sign in to X with the handle you’ll use for setup. Open the [X Ads account picker](https://ads.x.com/account_select). If needed, enter via [X Ads Manager](https://ads.x.com/) and choose **account name** in the top right → **Switch accounts**. X may open the sole account directly.
2. Select each ad account and confirm the same handle can view its paid campaigns and performance. The picker is also X’s documented place to find [your ad account IDs](https://help.x.com/en/using-x/premium-organizations).
3. For an account you can’t see, ask that account’s X Ads administrator to open it and choose **account name → Edit access to account → Add access**, enter your X handle, choose **Campaign analyst**, and click **Save changes**. If the handle is already listed, use **Edit access**. Return to the picker under your own handle and check again. [X multi-user login walkthrough](https://help.x.com/en/business-and-advertising/multi-user-login-faq) · [X ad account permissions](https://docs.x.com/x-ads-api/fundamentals/accessing-ads-accounts)

You’re ready when one handle can see paid campaign performance in every account you intend to connect. An OpenADS workspace uses one credential set for that handle.

## 2. Find the X developer app ID

Open the [X Developer Console](https://console.x.com/) with the same handle. Expand **Apps** and open your app. If you need one, choose **Create App** (called **New App** in X’s console overview) and enter a name, description, and use case. On the app details page, copy the **App ID** from the address bar. You’ll use it to identify the developer app on the access request. The ad account IDs from step 1 identify the accounts you’ll select later. [X developer apps](https://docs.x.com/fundamentals/developer-apps) · [X Developer Console overview](https://docs.x.com/fundamentals/developer-portal)

## 3. Request Standard Access and wait for approval

If the exact app already has Ads API Standard Access, go to step 4. Otherwise open the [Ads API Access Form](https://docs.x.com/forms/ads-api-access), provide the **App ID**, and request **Standard Access**. Standard Access includes campaign management and analytics endpoints. The Conversion Only tier covers conversion endpoints. [X Ads API step-by-step guide](https://docs.x.com/x-ads-api/getting-started/step-by-step-guide)

Copy this description if it matches your use case. The checklist in OpenADS has a **Copy** button for the same text.

> I use OpenADS for read-only reporting on X ad accounts I manage or have permission to report on. It reads account and campaign details and analytics to show spend, impressions, and clicks by campaign.

**Pause here after submitting.** Return to step 4 after X confirms that Standard Access is approved for this app.

## 4. Get the four values after approval

In the Developer Console, open **Apps → your approved app → Keys and tokens**. Use the app’s existing API key pair if you have it saved. Generate the user token pair for the handle from step 1. If the pair was issued before approval, **regenerate** it after approval as X directs. Regeneration invalidates the replaced values, so update any integration that used them. X shows new values once. Save them in secure storage. [X API Key and Secret](https://docs.x.com/fundamentals/authentication/oauth-1-0a/api-key-and-secret) · [X Ads API authentication](https://docs.x.com/x-ads-api/fundamentals/making-authenticated-requests)

| Value from X | OpenADS field | What it identifies |
| --- | --- | --- |
| API Key, also called Consumer Key | **API Key (Consumer Key)** | The approved developer app |
| API Key Secret, also called Consumer Secret | **API Key Secret (Consumer Secret)** | The approved developer app |
| OAuth 1.0a Access Token | **Access Token** | The X user whose ad account access is used |
| OAuth 1.0a Access Token Secret | **Access Token Secret** | The same X user and app |

Use all four values from the same app. The **Bearer Token** is app-only, and the **OAuth 2.0 Client ID and Secret** are for a different flow. The OpenADS form takes the four OAuth 1.0a values in the table.

**X screen reference.** See X's [Ads Manager guide](https://help.x.com/en/business-and-advertising/x-ads-manager) for examples of its campaign filters and metrics.

## Connect and assign the accounts

1. Return to **Sources → X Ads → Set up X Ads**. Paste the four values into the matching fields, then choose **Save credentials and discover**. A successful save opens **Ad accounts** on the same page and lists the ad account names and IDs returned by X.

   ![OpenADS X Ads setup checklist above four empty credential fields](assets/x-ads/setup.png)

   *OpenADS setup screen captured locally. The credential fields are empty.*

2. Under **Ad accounts**, match the names and IDs with the accounts from step 1. Check every account you want to report on and click **Save account selection**. Confirm you see **X Ads account selection saved**. If an account is missing, correct that handle’s access in Ads Manager, then click **Refresh accounts** and select it.

   ![OpenADS X Ads account selection showing Fixture Store and Fixture Studio selected](assets/x-ads/account-selection.png)

   *Two synthetic ad accounts saved in a local fixture. In the current UI, use **Open Projects** below the saved selection to assign them.*

3. Selected accounts appear in **All projects** in **Overview**. To show them inside a specific project, choose **Open Projects** below the saved selection to jump to **Ad accounts**. Create a project with **New project** if needed. Under **X Ads**, choose a project from the dropdown beside each account you want to assign and wait for **Saved**.
4. Open **Overview**. Choose **All projects** in the sidebar or select the intended project if you assigned the accounts in step 3. Select **X Ads** and **7 days**. When the report includes multiple accounts, open the **All accounts** filter and choose one. Confirm the expected campaigns appear and **Export CSV** includes the expected account ID, campaign ID, and billing currency. Compare spend, impressions, and clicks with X Ads Manager for the same dates, account timezone, and placement. Repeat for each account.

## What the report covers

- The Worker sends HTTPS GETs with OAuth 2.0 user bearer tokens or legacy OAuth 1.0a signatures to `ads-api.x.com`. It lists accessible accounts, uses the v12 Active Entities endpoint to find campaigns for the requested period and placement, and requests metadata and stats for those campaign IDs, including deleted campaigns that still have reportable activity. To find late billing adjustments, the lookup can extend up to 14 days beyond the selected period, but the stats requests stay within that period. Ads API Standard Access itself permits writes; reporting only sends read requests. [Campaign Management reference](https://docs.x.com/x-ads-api/campaign-management/reference) · [Analytics reference](https://docs.x.com/x-ads-api/analytics)
- Reports use campaign-level `impressions`, `clicks` and `billed_charge_local_micro` from the `ENGAGEMENT` and `BILLING` metric groups. The campaign response supplies the currency. X's clicks can include engagement clicks. Spend stays in the campaign's billing currency and is rounded to that currency's minor unit after the chunks are summed. Conversions, attribution, reach, and campaign drill-down are unavailable in v1. Conversion cells are blank in CSV.
- V1 requests the documented `ALL_ON_TWITTER` placement only. Spotlight, Trend and off-X placements are outside this coverage. The dashboard and CSV label the scope. Ads Manager totals can differ with other placements selected. X says metrics can settle over 24 hours and spend can be adjusted for up to 14 days. [X Ads Analytics](https://docs.x.com/x-ads-api/analytics)
- X requires whole-hour timestamps and an exclusive end. OpenADS resolves date boundaries in each account's reporting timezone, splits requests into at most seven elapsed days and up to 20 campaign IDs, and cuts today off at the latest whole hour. Fractional-hour or unresolved account-local midnight boundaries are unsupported. X documents that historical account timezone switches can introduce gaps. [X Ads Analytics limits](https://docs.x.com/x-ads-api/analytics#synchronous-vs-asynchronous) · [X Ads timezones](https://docs.x.com/x-ads-api/fundamentals/timezones)
- Account discovery is limited to 10 pages of 100 accounts, and you can select up to 25 accounts. The X portion of a report has a 20-second deadline and can make up to 40 requests. Mixed reports give Google and Meta priority in the shared request budget. If the report reaches a limit, choose **X Ads** on its own first, then narrow the date range or account selection if needed. X documents a user-level synchronous analytics limit of 250 requests per 15 minutes. OpenADS reports on demand; it does not run background jobs or backfills. [X Ads pagination](https://docs.x.com/x-ads-api/fundamentals/pagination) · [X Ads Analytics](https://docs.x.com/x-ads-api/analytics)

## Troubleshooting and recovery

| What you see | What to check |
| --- | --- |
| OAuth 2.0 fails | Verify the exact callback, Native App type, Ads plan, Client ID and requested scopes. Reconnect in the same browser. |
| X rejects legacy credentials | Confirm Standard Access is approved for the exact app, regenerate the owner token and secret after approval, and verify the consumer pair and token pair came from the same app. Check read access in Ads Manager under the owner identity. Replace all four fields together. |
| An account is missing | Check that the owner handle can see paid campaigns on that account in Ads Manager. Refresh accounts. A previously selected account missing from a successful refresh is marked **Access unconfirmed** and keeps its selection and project assignment. Deselect it to continue reporting on other selected accounts while access is fixed. |
| Refresh fails or returns an incomplete list | The saved grant, account selection and project assignments stay in place. Try again after resolving access, paging or upstream errors. A replacement grant must still discover every currently selected account. |
| Report is unavailable or partial | Narrow the X date or account filters. For rate limiting, wait until X's limit resets before retrying. If an X account fails, broader reports omit X totals and retain available Google Ads or Meta Ads figures. Filter to a healthy X account to fetch its report independently. |
| Encryption key is unavailable | Restore the original `TOKEN_ENCRYPTION_KEY` from its secure backup, or save the X grant again with the configured encryption key. |
| Remove the source | Confirm **Disconnect** in OpenADS to remove the stored X grant, accounts and their project assignments. Projects themselves remain. To invalidate the owner token at X, revoke or regenerate it in the Developer Console. |

Use [development notes](dev.md) for the route contract and a local verification checklist.
