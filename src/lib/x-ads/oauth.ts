import { randomToken } from '../crypto.ts';

export interface XCredentials {
  consumerKey: string;
  consumerSecret: string;
  accessToken: string;
  accessTokenSecret: string;
}

const encode = (value: string) => encodeURIComponent(value).replace(/[!'()*]/g,
  char => '%' + char.charCodeAt(0).toString(16).toUpperCase());
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const bytes = new TextEncoder();

/** RFC 5849 query-only signing. X requires HMAC-SHA1 for Ads API requests. */
export async function signXRequest(
  method: string, url: URL, credentials: XCredentials,
  nonce = randomToken(), timestamp = Math.floor(Date.now() / 1000),
): Promise<string> {
  const oauth = {
    oauth_consumer_key: credentials.consumerKey,
    oauth_nonce: nonce,
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: String(timestamp),
    oauth_token: credentials.accessToken,
    oauth_version: '1.0',
  };
  const parameters = [...url.searchParams, ...Object.entries(oauth)]
    .map(([key, value]) => [encode(key), encode(value)] as const)
    .sort(([ak, av], [bk, bv]) => compare(ak, bk) || compare(av, bv))
    .map(([key, value]) => `${key}=${value}`).join('&');
  const base = [method.toUpperCase(), url.origin + url.pathname, parameters].map(encode).join('&');
  const secret = `${encode(credentials.consumerSecret)}&${encode(credentials.accessTokenSecret)}`;
  const key = await crypto.subtle.importKey('raw', bytes.encode(secret), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key, bytes.encode(base)));
  const header = { ...oauth, oauth_signature: btoa(String.fromCharCode(...signature)) };
  return 'OAuth ' + Object.entries(header).map(([key, value]) => `${key}="${encode(value)}"`).join(', ');
}
