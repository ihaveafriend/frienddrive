/**
* 职责：内存版 Google Drive / OAuth 假服务，作为 fetchImpl 注入，测试不访问真实网络。
* Purpose: in-memory fake Google Drive / OAuth API injected as fetchImpl so tests never hit the real network.
* 依赖 / Dependencies: node:stream.
* 约束：calls 记录每次调用 {kind, account, ...}，transfer 测试按顺序断言；账号由 Bearer 令牌区分（access-a / access-b）。
* Invariants: calls logs each call {kind, account, ...} and transfer tests assert the order; accounts are told apart by Bearer token (access-a / access-b).
* 选项：corruptCopy 让副本大小 +5（模拟校验失败）；failShare 让共享失败。/ Options: corruptCopy makes copies 5 bytes larger; failShare makes sharing fail.
*/
import { Readable } from 'node:stream';

/** 创建 mock，返回 {fetchImpl, calls, files, permissions, accounts}。/ Create the mock. */
export function createMockGoogle({ corruptCopy = false, failShare = false } = {}) {
  const calls = [];
  const issued = new Map([
    ['access-a', 'a'],
    ['access-b', 'b'],
  ]);
  const accounts = {
    a: { key: 'a', email: 'a@example.com', driveId: 'drive-a' },
    b: { key: 'b', email: 'b@example.com', driveId: 'drive-b' },
  };
  const files = new Map([
    ['file-1', {
      id: 'file-1',
      name: 'Iceland 4K.mp4',
      mimeType: 'video/mp4',
      size: '8600',
      md5Checksum: 'abc123abc123abc123abc123abc123ab',
      thumbnailLink: 'https://thumb.example/file-1.jpg',
      modifiedTime: '2026-12-01T00:00:00.000Z',
      parents: ['root'],
      trashed: false,
      owner: 'a',
      videoMediaMetadata: { durationMillis: '8000' },
    }],
  ]);
  const permissions = [];
  let permSeq = 1;
  let copySeq = 1;

  /** 不区分大小写读取请求头 / Case-insensitive header lookup. */
  function header(headers, name) {
    if (!headers) return undefined;
    const wanted = name.toLowerCase();
    for (const [key, value] of Object.entries(headers)) {
      if (key.toLowerCase() === wanted) return value;
    }
    return undefined;
  }

  /** 构造 JSON 响应（模拟 fetch Response）/ Build a JSON response mimicking fetch Response. */
  function json(status, body, extra = {}) {
    const payload = JSON.stringify(body);
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: {
        get(name) {
          const lower = name.toLowerCase();
          if (lower === 'content-type') return extra['content-type'] || 'application/json';
          if (lower === 'content-length') return String(Buffer.byteLength(payload));
          return extra[lower] || null;
        },
      },
      async json() { return body; },
      async text() { return payload; },
      async arrayBuffer() { return Buffer.from(payload); },
      body: Readable.toWeb(Readable.from([Buffer.from(payload)])),
    };
  }

  /** 构造二进制响应（缩略图/媒体）/ Build a binary response (thumbnails/media). */
  function bytesResponse(status, bytes, contentType, extra = {}) {
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: {
        get(name) {
          const lower = name.toLowerCase();
          if (lower === 'content-type') return contentType;
          if (lower === 'content-length') return String(bytes.length);
          return extra[lower] || null;
        },
      },
      async arrayBuffer() { return bytes; },
      async text() { return bytes.toString(); },
      async json() { return {}; },
      body: Readable.toWeb(Readable.from([bytes])),
    };
  }

  /** 由 Authorization 头识别账号 / Identify the account from the Authorization header. */
  function accountFromAuth(headers) {
    const token = String(header(headers, 'authorization') || '').replace(/^Bearer\s+/i, '');
    const key = issued.get(token);
    return key ? accounts[key] : null;
  }

  /** 去掉内部字段 owner，输出 Google 风格文件 / Drop internal owner field, output Google-style file. */
  function publicFile(file) {
    return {
      id: file.id,
      name: file.name,
      mimeType: file.mimeType,
      size: file.size,
      md5Checksum: file.md5Checksum,
      thumbnailLink: file.thumbnailLink,
      modifiedTime: file.modifiedTime,
      parents: file.parents,
      trashed: file.trashed,
      videoMediaMetadata: file.videoMediaMetadata,
    };
  }

  /** 拥有者或被共享者可访问 / Owner or shared recipient may access. */
  function canAccess(file, account) {
    if (!file || !account) return false;
    if (file.owner === account.key) return true;
    return permissions.some((item) => item.fileId === file.id && item.email === account.email);
  }

  /** 路由模拟请求：令牌刷新、缩略图、列表、about、媒体、共享、撤销、复制、删除、读取。/ Route simulated requests: refresh, thumb, list, about, media, share, revoke, copy, trash, get. */
  async function fetchImpl(url, options = {}) {
    const method = String(options.method || 'GET').toUpperCase();
    const u = new URL(url);
    const headers = options.headers || {};

    if (u.origin === 'https://oauth2.googleapis.com' && u.pathname === '/token') {
      const params = new URLSearchParams(typeof options.body === 'string' ? options.body : '');
      const refresh = params.get('refresh_token');
      const key = refresh === 'refresh-a' ? 'a' : refresh === 'refresh-b' ? 'b' : null;
      calls.push({ kind: 'refresh', account: key, refresh });
      if (!key) return json(400, { error: 'invalid_grant' });
      const access = key === 'a' ? 'access-a' : 'access-b';
      issued.set(access, key);
      return json(200, {
        access_token: access,
        expires_in: 3600,
        refresh_token: refresh,
        token_type: 'Bearer',
      });
    }

    if (u.hostname === 'thumb.example') {
      const account = accountFromAuth(headers);
      calls.push({ kind: 'thumb', account: account?.key || null, url });
      if (!account) return json(401, { error: { message: 'unauthorized' } });
      return bytesResponse(200, Buffer.from([0xff, 0xd8, 0xff, 0xd9]), 'image/jpeg');
    }

    const account = accountFromAuth(headers);
    if (!account) {
      calls.push({ kind: 'unauthorized', url, method });
      return json(401, { error: { message: 'unauthorized' } });
    }

    if (u.pathname === '/drive/v3/about') {
      calls.push({ kind: 'about', account: account.key });
      return json(200, {
        user: { emailAddress: account.email, displayName: account.email },
        storageQuota: { limit: '2199023255552', usage: '1000' },
      });
    }

    const parts = u.pathname.split('/').filter(Boolean);
    if (parts[0] !== 'drive' || parts[1] !== 'v3' || parts[2] !== 'files') {
      calls.push({ kind: 'unknown', url, method });
      return json(404, { error: { message: 'unknown' } });
    }

    if (parts.length === 3 && method === 'GET') {
      calls.push({ kind: 'list', account: account.key });
      const owned = [...files.values()].filter((file) => file.owner === account.key && !file.trashed);
      return json(200, { files: owned.map(publicFile) });
    }

    const fileId = decodeURIComponent(parts[3] || '');
    const extra = parts[4];
    const file = files.get(fileId);

    if (!extra && method === 'GET' && u.searchParams.get('alt') === 'media') {
      const range = header(headers, 'range') || null;
      calls.push({ kind: 'stream', account: account.key, fileId, range });
      if (!canAccess(file, account)) return json(404, { error: { message: 'not found' } });
      const bytes = Buffer.from(`video-bytes-${fileId}`);
      if (range) {
        const match = /^bytes=(\d+)-(\d*)$/.exec(range);
        const start = Number(match[1]);
        const end = match[2] === '' ? bytes.length - 1 : Math.min(Number(match[2]), bytes.length - 1);
        const slice = bytes.subarray(start, end + 1);
        return bytesResponse(206, slice, 'video/mp4', { 'content-range': `bytes ${start}-${end}/${bytes.length}` });
      }
      return bytesResponse(200, bytes, 'video/mp4');
    }

    if (extra === 'permissions' && method === 'POST') {
      const body = JSON.parse(options.body || '{}');
      calls.push({
        kind: 'share',
        account: account.key,
        fileId,
        email: body.emailAddress,
        role: body.role,
        sendNotificationEmail: u.searchParams.get('sendNotificationEmail'),
      });
      if (failShare || !file || file.owner !== account.key) return json(403, { error: { message: 'forbidden' } });
      const permission = {
        id: `perm-${permSeq++}`,
        fileId,
        email: body.emailAddress,
        role: body.role,
      };
      permissions.push(permission);
      calls[calls.length - 1].permissionId = permission.id;
      return json(200, { id: permission.id, role: body.role, type: 'user', emailAddress: body.emailAddress });
    }

    if (extra === 'permissions' && method === 'DELETE') {
      const permissionId = decodeURIComponent(parts[5] || '');
      calls.push({ kind: 'revoke', account: account.key, fileId, permissionId });
      const index = permissions.findIndex((item) => item.id === permissionId);
      if (index >= 0) permissions.splice(index, 1);
      return json(204, {});
    }

    if (extra === 'copy' && method === 'POST') {
      const body = JSON.parse(options.body || '{}');
      calls.push({ kind: 'copy', account: account.key, fileId, name: body.name, supportsAllDrives: u.searchParams.get('supportsAllDrives') });
      if (!canAccess(file, account) || file.trashed) return json(403, { error: { message: 'forbidden' } });
      const id = `copy-${copySeq++}`;
      const copy = {
        ...file,
        id,
        name: body.name || file.name,
        size: corruptCopy ? String(Number(file.size) + 5) : file.size,
        owner: account.key,
        trashed: false,
        parents: ['root'],
      };
      files.set(id, copy);
      return json(200, publicFile(copy));
    }

    if (!extra && method === 'PATCH') {
      const body = JSON.parse(options.body || '{}');
      calls.push({ kind: 'trash', account: account.key, fileId, trashed: Boolean(body.trashed) });
      if (!file || file.owner !== account.key) return json(404, { error: { message: 'not found' } });
      if (body.trashed) file.trashed = true;
      return json(200, publicFile(file));
    }

    if (!extra && method === 'GET') {
      calls.push({ kind: 'get', account: account.key, fileId });
      if (!file || !canAccess(file, account)) return json(404, { error: { message: 'not found' } });
      return json(200, publicFile(file));
    }

    calls.push({ kind: 'unknown', url, method });
    return json(404, { error: { message: 'unknown' } });
  }

  return { fetchImpl, calls, files, permissions, accounts };
}
