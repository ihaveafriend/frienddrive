import { Readable } from 'node:stream';
import { httpError } from '../util.js';
import { refreshAccessToken } from './oauth.js';

const DRIVE = 'https://www.googleapis.com/drive/v3';
const FILE_FIELDS = [
  'id',
  'name',
  'mimeType',
  'size',
  'md5Checksum',
  'thumbnailLink',
  'modifiedTime',
  'parents',
  'trashed',
  'videoMediaMetadata',
].join(',');

function mapGoogleFile(file) {
  const duration = file.videoMediaMetadata?.durationMillis;
  return {
    fileId: file.id,
    name: file.name || 'Untitled',
    mimeType: file.mimeType || 'application/octet-stream',
    sizeBytes: file.size == null ? 0 : Number(file.size),
    md5Checksum: file.md5Checksum || null,
    thumbnailLink: file.thumbnailLink || null,
    videoDurationMs: duration == null ? null : Number(duration),
    modifiedTime: file.modifiedTime || null,
    parents: Array.isArray(file.parents) ? file.parents : [],
    trashed: Boolean(file.trashed),
  };
}

function toNodeStream(body) {
  if (!body) return Readable.from([]);
  if (typeof body.pipe === 'function') return body;
  if (typeof body.getReader === 'function') return Readable.fromWeb(body);
  return Readable.from(body);
}

export class GoogleDriveAdapter {
  id = 'googleDrive';
  displayName = 'Google Drive';

  constructor({ fetchImpl, tokenStore, oauthConfig, accountDirectory, now = Date.now }) {
    this.fetchImpl = fetchImpl;
    this.tokenStore = tokenStore;
    this.oauthConfig = oauthConfig;
    this.accountDirectory = accountDirectory;
    this.now = now;
  }

  async listAccounts() {
    return this.accountDirectory.list();
  }

  async refreshToken(account) {
    const accessToken = await this.#ensureToken(account, { force: true });
    const stored = this.tokenStore.get(account.id);
    const expiresIn = stored?.expiryMs ? Math.max(0, Math.round((stored.expiryMs - this.now()) / 1000)) : 3600;
    return { accessToken, refreshToken: stored?.refreshToken || null, expiresIn };
  }

  async listFiles(account, { pageToken } = {}) {
    const token = await this.#ensureToken(account);
    const params = new URLSearchParams({
      q: "trashed = false and mimeType != 'application/vnd.google-apps.folder'",
      pageSize: '1000',
      fields: `nextPageToken,files(${FILE_FIELDS})`,
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
      corpora: 'user',
    });
    if (pageToken) params.set('pageToken', pageToken);
    const payload = await this.#json(token, `${DRIVE}/files?${params.toString()}`);
    const files = (payload.files || [])
      .filter((file) => file.id && !String(file.mimeType || '').startsWith('application/vnd.google-apps.'))
      .map(mapGoogleFile);
    return { files, nextPageToken: payload.nextPageToken || null };
  }

  async getFile(account, fileId) {
    const token = await this.#ensureToken(account);
    const payload = await this.#json(
      token,
      `${DRIVE}/files/${encodeURIComponent(fileId)}?supportsAllDrives=true&fields=${FILE_FIELDS}`,
    );
    return mapGoogleFile(payload);
  }

  async getQuota(account) {
    const token = await this.#ensureToken(account);
    const payload = await this.#json(
      token,
      `${DRIVE}/about?fields=${encodeURIComponent('user(emailAddress,displayName),storageQuota(limit,usage)')}`,
    );
    const quota = payload.storageQuota || {};
    return {
      limitBytes: quota.limit == null ? null : Number(quota.limit),
      usedBytes: quota.usage == null ? 0 : Number(quota.usage),
      email: payload.user?.emailAddress || account.email || null,
      displayName: payload.user?.displayName || null,
    };
  }

  async getThumbnail(account, file) {
    const token = await this.#ensureToken(account);
    let link = file.thumbnailLink;
    if (!link) {
      const meta = await this.getFile(account, file.fileId);
      link = meta.thumbnailLink;
    }
    if (!link) {
      const svg = placeholderSvg(file.name || 'File');
      const buffer = Buffer.from(svg);
      return {
        statusCode: 200,
        contentType: 'image/svg+xml',
        contentLength: buffer.length,
        contentRange: null,
        stream: Readable.from([buffer]),
      };
    }
    let response = await this.fetchImpl(link, { headers: { Authorization: `Bearer ${token}` } });
    if (response.status === 401 || response.status === 403) {
      const joiner = link.includes('?') ? '&' : '?';
      response = await this.fetchImpl(`${link}${joiner}access_token=${encodeURIComponent(token)}`);
    }
    if (!response.ok) throw httpError(502, 'thumbnail_failed', 'Google Drive did not return a thumbnail.');
    const buffer = Buffer.from(await response.arrayBuffer());
    return {
      statusCode: 200,
      contentType: response.headers.get('content-type') || 'image/jpeg',
      contentLength: buffer.length,
      contentRange: null,
      stream: Readable.from([buffer]),
    };
  }

  async openReadStream(account, file, rangeHeader) {
    const token = await this.#ensureToken(account);
    const headers = { Authorization: `Bearer ${token}` };
    if (rangeHeader) headers.Range = rangeHeader;
    const response = await this.fetchImpl(
      `${DRIVE}/files/${encodeURIComponent(file.fileId)}?alt=media&supportsAllDrives=true`,
      { headers },
    );
    if (!response.ok && response.status !== 206) {
      throw httpError(502, 'stream_failed', 'Google Drive did not stream this file.');
    }
    const lengthHeader = response.headers.get('content-length');
    return {
      statusCode: response.status,
      contentType: response.headers.get('content-type') || file.mimeType || 'application/octet-stream',
      contentLength: lengthHeader == null ? null : Number(lengthHeader),
      contentRange: response.headers.get('content-range'),
      stream: toNodeStream(response.body),
    };
  }

  async trashFile(account, fileId) {
    const token = await this.#ensureToken(account);
    await this.#json(
      token,
      `${DRIVE}/files/${encodeURIComponent(fileId)}?supportsAllDrives=true&fields=${FILE_FIELDS}`,
      { method: 'PATCH', body: { trashed: true } },
    );
    return { trashed: true, fileId };
  }

  async shareFile(account, fileId, email, role = 'reader') {
    const token = await this.#ensureToken(account);
    const payload = await this.#json(
      token,
      `${DRIVE}/files/${encodeURIComponent(fileId)}/permissions?supportsAllDrives=true&sendNotificationEmail=false&fields=id,role,type,emailAddress`,
      { method: 'POST', body: { role, type: 'user', emailAddress: email } },
    );
    if (!payload.id) throw httpError(502, 'share_failed', 'Google Drive did not create a permission.');
    return { permissionId: payload.id, role: payload.role || role, email };
  }

  async revokePermission(account, fileId, permissionId) {
    const token = await this.#ensureToken(account);
    const response = await this.fetchImpl(
      `${DRIVE}/files/${encodeURIComponent(fileId)}/permissions/${encodeURIComponent(permissionId)}?supportsAllDrives=true`,
      { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } },
    );
    if (!response.ok && response.status !== 204) {
      throw httpError(502, 'revoke_failed', 'Google Drive did not revoke the temporary permission.');
    }
    return { revoked: true };
  }

  async copyFile(account, fileId, { name } = {}) {
    const token = await this.#ensureToken(account);
    const payload = await this.#json(
      token,
      `${DRIVE}/files/${encodeURIComponent(fileId)}/copy?supportsAllDrives=true&fields=${FILE_FIELDS}`,
      { method: 'POST', body: name ? { name } : {} },
    );
    return mapGoogleFile(payload);
  }

  async #ensureToken(account, { force = false } = {}) {
    const stored = this.tokenStore.get(account.id);
    if (!stored || (!stored.accessToken && !stored.refreshToken)) {
      throw httpError(401, 'not_connected', 'This Google Drive account is not connected.');
    }
    const fresh = stored.accessToken && stored.expiryMs && stored.expiryMs - 60_000 > this.now();
    if (!force && fresh) return stored.accessToken;
    if (!stored.refreshToken) return stored.accessToken;
    const config = this.oauthConfig.get();
    if (!config.clientId || !config.clientSecret) {
      throw httpError(400, 'oauth_not_configured', 'Add a Google OAuth client in the Drives tab.');
    }
    const refreshed = await refreshAccessToken(this.fetchImpl, {
      clientId: config.clientId,
      clientSecret: config.clientSecret,
      refreshToken: stored.refreshToken,
    });
    const next = {
      accessToken: refreshed.access_token,
      refreshToken: refreshed.refresh_token || stored.refreshToken,
      expiryMs: this.now() + (Number(refreshed.expires_in) || 3600) * 1000,
    };
    this.tokenStore.save(account.id, next);
    return next.accessToken;
  }

  async #json(token, url, { method = 'GET', body } = {}) {
    const response = await this.fetchImpl(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const status = response.status === 401 ? 401 : response.status === 404 ? 404 : 502;
      throw httpError(status, 'google_api', 'Google Drive rejected the request.');
    }
    return payload;
  }
}

function placeholderSvg(name) {
  const safe = String(name).replace(/[<>&"]/g, '').slice(0, 24);
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="480" height="480" viewBox="0 0 480 480">
  <rect width="480" height="480" fill="#e5e5ea"/>
  <text x="240" y="248" text-anchor="middle" font-family="sans-serif" font-size="28" fill="#3a3a3c">${safe}</text>
</svg>`;
}
