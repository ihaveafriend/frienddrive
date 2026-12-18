import { httpError } from '../util.js';

export const GOOGLE_SCOPES = [
  'openid',
  'email',
  'https://www.googleapis.com/auth/drive',
].join(' ');

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';

export function buildAuthUrl({ clientId, redirectUri, state }) {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: GOOGLE_SCOPES,
    access_type: 'offline',
    prompt: 'consent select_account',
    include_granted_scopes: 'true',
    state,
  });
  return `${AUTH_URL}?${params.toString()}`;
}

export async function exchangeAuthCode(fetchImpl, { clientId, clientSecret, code, redirectUri }) {
  return postToken(fetchImpl, {
    client_id: clientId,
    client_secret: clientSecret,
    code,
    redirect_uri: redirectUri,
    grant_type: 'authorization_code',
  });
}

export async function refreshAccessToken(fetchImpl, { clientId, clientSecret, refreshToken }) {
  return postToken(fetchImpl, {
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  });
}

async function postToken(fetchImpl, fields) {
  const response = await fetchImpl(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw httpError(401, 'oauth_failed', 'Google did not accept the OAuth credentials.');
  }
  if (!payload.access_token) {
    throw httpError(401, 'oauth_failed', 'Google did not return an access token.');
  }
  return payload;
}
