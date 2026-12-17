# Connect OpenAI Ads

This connector uses one ad account per OpenADS workspace. The operator supplies a dedicated [Advertiser API key](https://developers.openai.com/ads/api-overview) from Ads Manager settings. Keep it separate from model API credentials. Treat the key as sensitive even though this connector only sends GET requests.

1. Sign in as a workspace admin. In **Sources**, choose **OpenAI Ads → Connect OpenAI Ads**.
2. Enter the key in the password field. The Worker verifies the account with [GET /v1/ad_account](https://developers.openai.com/ads/api-reference/authentication) before storing the encrypted key. Workspace members can see the reports.
3. In **Projects**, assign the account. Existing clients granted access to that project will also receive its reports.
4. In **Overview**, select the project and **OpenAI Ads**. Compare a completed interval in the account timezone with Ads Manager.

The [Insights report](https://developers.openai.com/ads/reporting) covers campaign spend, impressions, clicks and platform-attributed conversions. Missing conversions remain unavailable. This connection does not install a pixel, upload events or change campaigns. OpenAI campaign drill-down is unavailable in this version. If a later page fails, discard the incomplete report and retry a shorter interval.

Use **Replace API key** to rotate credentials for the same account. Verify a report before revoking the old key in Ads Manager. **Disconnect** deletes the local encrypted key and account assignment. Revoke the key separately in Ads Manager.
