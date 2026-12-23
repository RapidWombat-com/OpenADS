export const xFeedback = {
  connected: 'OAuth 2.0 authorization completed.',
  failed: 'The X connection was not saved. Start a new authorization from this page.',
  cancelled: 'Authorization cancelled. Your saved settings are unchanged.',
  expired: 'The connection changed or the link expired. Start again in the same browser.',
  accounts: 'Use an X login that can access all selected ad accounts, then try again.',
  client: 'X rejected the OAuth client. Verify the Native app type and OAuth 2.0 Client ID.',
  code: 'X rejected the authorization code. Start again and finish the approval in the same tab.',
  exchange: 'OpenADS could not exchange the authorization code with X. Try a new authorization.',
  response: 'X returned an incomplete token response. Check the OAuth app and retry.',
  refresh: 'X did not issue offline access. Authorize the app again with offline access.',
  scopes: 'X did not grant all requested permissions. Approve Ads read and write, media and offline access.',
  access: 'X authorized the login but denied access to the Ads API. Check the Ads plan and account permissions.',
  limited: 'X rate limited this request. Wait for the rate limit to reset before retrying.',
  discovery: 'X authorization succeeded, but OpenADS could not load the ad accounts. Try again later.',
  storage: 'OpenADS could not save the connection. Ask the operator to check D1 and the encryption key.',
};

export type XFailureCode = Exclude<keyof typeof xFeedback, 'connected'>;

export class XConnectError extends Error {
  readonly code: XFailureCode;

  constructor(code: XFailureCode) {
    super(xFeedback[code]);
    this.code = code;
  }
}
