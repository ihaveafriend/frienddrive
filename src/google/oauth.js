/**
* 职责：Google OAuth 2.0 辅助函数：生成授权链接、用授权码换令牌、用刷新令牌换新访问令牌。
* Purpose: Google OAuth 2.0 helpers: build the consent URL, exchange an auth code, refresh an access token.
* 依赖 / Dependencies: util.js (httpError); 网络通过传入的 fetchImpl（测试可替换）。/ network via injected fetchImpl.
* 约束：必须保留 access_type=offline 和 prompt=consent，否则 Google 不返回 refresh_token，重启后无法续期。
* Invariants: keep access_type=offline and prompt=consent, otherwise Google omits refresh_token and tokens cannot renew.
* 注意：scope 含完整 drive 权限，跨账号共享/复制需要它。/ Note: the full drive scope is needed for cross-account share/copy.
*/
import { httpError } from '../util.js';

/** 请求的权限范围（空格分隔）/ Requested scopes (space separated). */
export const GOOGLE_SCOPES = [
  'openid',
  'email',
  'https://www.googleapis.com/auth/drive',
].join(' ');

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';

/**
* 生成 Google 授权页 URL。/ Build the Google consent page URL.
* @param {{clientId, redirectUri, state}} p state 为防 CSRF 随机串 / state is the CSRF nonce.
* @returns {string} URL. prompt 含 select_account，方便连续连接多个账号 / select_account lets users pick another account.
*/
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

/** 授权码 → 令牌（access_token, refresh_token, expires_in）。/ Exchange auth code for tokens. 网络 / network: POST oauth2 token endpoint. */
export async function exchangeAuthCode(fetchImpl, { clientId, clientSecret, code, redirectUri }) {
  return postToken(fetchImpl, {
    client_id: clientId,
    client_secret: clientSecret,
    code,
    redirect_uri: redirectUri,
    grant_type: 'authorization_code',
  });
}

/** 用 refresh_token 换新 access_token。/ Exchange a refresh token for a new access token. 网络 / network. */
export async function refreshAccessToken(fetchImpl, { clientId, clientSecret, refreshToken }) {
  return postToken(fetchImpl, {
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  });
}

/** 统一 POST 令牌端点；失败或无 access_token 时抛 401 oauth_failed。/ Shared token POST; throws 401 oauth_failed on failure. */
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
