/**
* 职责：Google Drive 的 StorageAdapter 实现，把 Drive API v3 映射成统一契约。
* Purpose: Google Drive implementation of StorageAdapter; maps Drive API v3 onto the common contract.
* 依赖 / Dependencies: google/oauth.js (refreshAccessToken), util.js; 通过 tokenStore/oauthConfig/accountDirectory 访问 SQLite。
* 约束：所有请求带 supportsAllDrives=true；只索引二进制文件，跳过 Google 文档类（无 size/md5）。
* Invariants: every call sends supportsAllDrives=true; only binary files are indexed, Google Docs types (no size/md5) are skipped.
* 注意：跨账号复制依赖 shareFile(reader) → 目标账号 copyFile → revokePermission，顺序由 services/mutate.js 控制。
* Note: cross-account copy relies on shareFile(reader) -> target copyFile -> revokePermission, sequenced by services/mutate.js.
*/
import { Readable } from 'node:stream';
import { httpError } from '../util.js';
import { refreshAccessToken } from './oauth.js';

const DRIVE = 'https://www.googleapis.com/drive/v3';
/** 请求的文件字段；少取字段可省流量。/ File fields requested; limiting fields saves bandwidth. */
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

/**
* Google 文件 → 统一远程文件对象。size 和 durationMillis 是字符串，需转数字；缺失的 md5 为 null（Google 文档没有 md5）。
* Google file -> common remote file. size and durationMillis are strings and become numbers; missing md5 is null (Docs have none).
*/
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

/** 把 fetch 返回的 body（Web 流或 Node 流）统一成 Node Readable。/ Normalize a fetch body (Web or Node stream) to a Node Readable. */
function toNodeStream(body) {
  if (!body) return Readable.from([]);
  if (typeof body.pipe === 'function') return body;
  if (typeof body.getReader === 'function') return Readable.fromWeb(body);
  return Readable.from(body);
}

/** Google Drive 适配器，id = 'googleDrive'。/ Google Drive adapter, id = 'googleDrive'. */
export class GoogleDriveAdapter {
  id = 'googleDrive';
  displayName = 'Google Drive';

  /** @param {{fetchImpl, tokenStore, oauthConfig, accountDirectory, now}} deps 由 registry.js 注入 / injected by registry.js. */
  constructor({ fetchImpl, tokenStore, oauthConfig, accountDirectory, now = Date.now }) {
    this.fetchImpl = fetchImpl;
    this.tokenStore = tokenStore;
    this.oauthConfig = oauthConfig;
    this.accountDirectory = accountDirectory;
    this.now = now;
  }

  /** 列出已连接账号 {id, email, label}。/ List connected accounts. SQLite 读 / read. */
  async listAccounts() {
    return this.accountDirectory.list();
  }

  /** 强制刷新令牌，返回 {accessToken, refreshToken, expiresIn}。/ Force-refresh tokens. 网络 + SQLite 写 / network + SQLite write. */
  async refreshToken(account) {
    const accessToken = await this.#ensureToken(account, { force: true });
    const stored = this.tokenStore.get(account.id);
    const expiresIn = stored?.expiryMs ? Math.max(0, Math.round((stored.expiryMs - this.now()) / 1000)) : 3600;
    return { accessToken, refreshToken: stored?.refreshToken || null, expiresIn };
  }

  /**
  * 列出一页未删除的非文件夹文件（每页最多 1000）。/ List one page of non-trashed, non-folder files (up to 1000).
  * @returns {{files: object[], nextPageToken: string|null}} 由 sync.js 循环翻页 / sync.js loops over pages.
  */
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

  /** 读取单个文件元数据。/ Get one file's metadata. 迁移时用于校验源文件和副本大小 / used to verify source and copy size during transfer. */
  async getFile(account, fileId) {
    const token = await this.#ensureToken(account);
    const payload = await this.#json(
      token,
      `${DRIVE}/files/${encodeURIComponent(fileId)}?supportsAllDrives=true&fields=${FILE_FIELDS}`,
    );
    return mapGoogleFile(payload);
  }

  /** 读取配额和账号邮箱/名称。/ Get quota plus account email/name. limitBytes 为 null 表示无限容量 / null limit means unlimited. */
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

  /**
  * 获取缩略图：总是按文件 id 读取当前 thumbnailLink 再下载；取不到时返回占位 SVG。数据库里存的 thumbnailLink 会过期，不再使用。
  * Get a thumbnail: always read the current thumbnailLink by file id, then download it; placeholder SVG if unavailable. The stored thumbnailLink expires and is no longer used.
  * 某些缩略图链接不接受 Authorization 头，401/403 时改用 ?access_token= 重试。
  * Some thumbnail URLs reject the Authorization header, so 401/403 is retried with ?access_token=.
  */
  async getThumbnail(account, file) {
    const placeholder = () => {
      const buffer = Buffer.from(placeholderSvg(file.name || 'File'));
      return {
        statusCode: 200,
        contentType: 'image/svg+xml',
        contentLength: buffer.length,
        contentRange: null,
        stream: Readable.from([buffer]),
      };
    };
    try {
      const token = await this.#ensureToken(account);
      // 不使用数据库里存的旧 thumbnailLink，按文件 id 向 Google 要当前链接。
      // Ignore the stored thumbnailLink; ask Google for the current link by file id.
      const meta = await this.getFile(account, file.fileId);
      const link = meta.thumbnailLink;
      if (!link) return placeholder();
      let response = await this.fetchImpl(link, { headers: { Authorization: 'Bearer ' + token } });
      if (response.status === 401 || response.status === 403) {
        const joiner = link.includes('?') ? '&' : '?';
        response = await this.fetchImpl(link + joiner + 'access_token=' + encodeURIComponent(token));
      }
      if (!response.ok) return placeholder();
      const buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.length === 0) return placeholder();
      return {
        statusCode: 200,
        contentType: response.headers.get('content-type') || 'image/jpeg',
        contentLength: buffer.length,
        contentRange: null,
        stream: Readable.from([buffer]),
      };
    } catch {
      // Google 取不到缩略图时返回占位图，不返回坏图 / placeholder instead of a broken image.
      return placeholder();
    }
  }

  /**
  * 流式读取文件内容，透传 Range 头和 Google 返回的 200/206 状态。/ Stream file bytes, forwarding Range and Google's 200/206 status.
  * 原因：视频拖动进度需要 206。/ Why: video seeking needs 206.
  */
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

  /** 移到回收站（PATCH trashed=true），可恢复，不永久删除。/ Move to trash (recoverable), never permanent delete. */
  async trashFile(account, fileId) {
    const token = await this.#ensureToken(account);
    await this.#json(
      token,
      `${DRIVE}/files/${encodeURIComponent(fileId)}?supportsAllDrives=true&fields=${FILE_FIELDS}`,
      { method: 'PATCH', body: { trashed: true } },
    );
    return { trashed: true, fileId };
  }

  /**
  * 把文件共享给某邮箱（默认 reader），不发通知邮件。/ Share a file with an email (reader by default), no notification email.
  * @returns {{permissionId, role, email}} permissionId 之后用于撤销 / permissionId is used later to revoke.
  */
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

  /** 撤销临时共享权限（DELETE，成功为 204）。/ Revoke a temporary permission (DELETE; 204 on success). */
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

  /** 以当前账号身份复制文件（服务器端复制，不经过本机）。/ Copy a file as this account (server-side, bytes never touch this host). */
  async copyFile(account, fileId, { name } = {}) {
    const token = await this.#ensureToken(account);
    const payload = await this.#json(
      token,
      `${DRIVE}/files/${encodeURIComponent(fileId)}/copy?supportsAllDrives=true&fields=${FILE_FIELDS}`,
      { method: 'POST', body: name ? { name } : {} },
    );
    return mapGoogleFile(payload);
  }

  /**
  * 取得可用访问令牌：距过期不足 60 秒或 force 时用 refresh_token 刷新并写回 tokenStore。
  * Get a usable access token; refresh via refresh_token (and persist) when <60s from expiry or forced.
  * 无令牌 → 401 not_connected；无 OAuth 客户端 → 400 oauth_not_configured。/ No token -> 401; no OAuth client -> 400.
  */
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

  /** 发送带 Bearer 的 JSON 请求；401/404 原样映射，其余错误统一 502 google_api。/ JSON request with Bearer; maps 401/404, others become 502. */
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

/** 无缩略图时的占位 SVG（去掉文件名中的特殊字符防注入）。/ Placeholder SVG when no thumbnail exists (strips special chars). */
function placeholderSvg(name) {
  const safe = String(name).replace(/[<>&"]/g, '').slice(0, 24);
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="480" height="480" viewBox="0 0 480 480">
  <rect width="480" height="480" fill="#e5e5ea"/>
  <text x="240" y="248" text-anchor="middle" font-family="sans-serif" font-size="28" fill="#3a3a3c">${safe}</text>
</svg>`;
}
