/**
* Google 缩略图缓存测试：数据库里存的旧 thumbnailLink 失效时仍返回真实图片；第二次请求走服务器缓存；文件内容变化后重新获取；Google 取不到时返回占位图。
* Google thumbnail cache tests: a stale stored thumbnailLink still yields a real image; the second request is served from the server cache; a changed file is refetched; a placeholder is returned when Google has no thumbnail.
*/
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { setSetting } from '../src/db.js';
import { nowIso } from '../src/util.js';
import { startApp } from './helpers.js';
import { createMockGoogle } from './mock-google.js';

const JPEG_A = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
const JPEG_B = Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x10, 0x45, 0x78, 0x69, 0x66, 0x00, 0x02, 0xff, 0xd9]);

function mountGoogle(ctx) {
  setSetting(ctx.db, 'google_client_id', 'test-client-id');
  setSetting(ctx.db, 'google_client_secret', 'test-client-secret');
  const now = nowIso();
  ctx.db.prepare(
    "INSERT INTO drives (id, provider, account_key, label, email, color, status, expires_at, quota_bytes, used_bytes, created_at, updated_at) VALUES ('drive-a', 'googleDrive', 'a@example.com', 'Account A', 'a@example.com', '#0A84FF', 'active', NULL, 1000, 10, ?, ?)",
  ).run(now, now);
  ctx.db.prepare('INSERT INTO oauth_tokens (drive_id, access_token, refresh_token, expiry_ms) VALUES (?, ?, ?, ?)')
    .run('drive-a', 'access-a', 'refresh-a', Date.now() + 3_600_000);
  ctx.db.prepare(
    "INSERT INTO files (id, drive_id, file_id, name, mime_type, size_bytes, md5_checksum, thumbnail_link, video_duration_ms, modified_time, parents, trashed, media_kind) VALUES ('local-file-1', 'drive-a', 'file-1', 'Iceland 4K.mp4', 'video/mp4', 8600, 'abc123abc123abc123abc123abc123ab', 'https://thumb.example/stale-file-1.jpg', 8000, '2026-12-01T00:00:00.000Z', '[\"root\"]', 0, 'video')",
  ).run();
}

/** 包装 mock：旧链接一律 403；新链接按版本返回图片；记录请求。/ Wrap the mock: stale links always 403; fresh links return images; record requests. */
function wrap(mock, state) {
  return async (url, options = {}) => {
    const u = new URL(url);
    if (u.hostname === 'thumb.example') {
      state.thumbUrls.push(url);
      if (u.pathname.includes('stale')) {
        return { ok: false, status: 403, headers: { get: () => null }, arrayBuffer: async () => Buffer.alloc(0), text: async () => '' };
      }
      const bytes = state.image;
      return { ok: true, status: 200, headers: { get: (n) => (n.toLowerCase() === 'content-type' ? 'image/jpeg' : null) }, arrayBuffer: async () => bytes, text: async () => '' };
    }
    if (u.pathname === '/drive/v3/files/file-1' && !u.searchParams.get('alt')) {
      state.metaCalls += 1;
      if (state.noThumb) {
        const res = await mock.fetchImpl(url, options);
        const body = await res.json();
        delete body.thumbnailLink;
        return { ...res, json: async () => body };
      }
      const res = await mock.fetchImpl(url, options);
      const body = await res.json();
      body.thumbnailLink = 'https://thumb.example/fresh-' + state.version + '.jpg';
      return { ...res, json: async () => body };
    }
    return mock.fetchImpl(url, options);
  };
}

async function get(base, p) {
  const res = await fetch(base + p);
  return { status: res.status, type: res.headers.get('content-type'), bytes: Buffer.from(await res.arrayBuffer()) };
}

test('stale stored thumbnail link still returns a real image, and the second request comes from cache', async () => {
  const mock = createMockGoogle();
  const state = { thumbUrls: [], metaCalls: 0, version: 1, image: JPEG_A, noThumb: false };
  const app = await startApp({ fetchImpl: wrap(mock, state) });
  try {
    mountGoogle(app.ctx);
    const first = await get(app.base, '/api/media/local-file-1/thumb');
    assert.equal(first.status, 200);
    assert.match(first.type, /^image\/jpeg/);
    assert.deepEqual(first.bytes, JPEG_A);
    assert.equal(state.thumbUrls.some((u) => u.includes('stale')), false, 'stored stale link must not be used');
    assert.equal(state.metaCalls, 1);
    const cacheFiles = fs.readdirSync(path.join(app.ctx.config.dataDir, 'thumb-cache'));
    assert.ok(cacheFiles.includes('local-file-1.jpg'));

    const googleCallsAfterFirst = state.thumbUrls.length + state.metaCalls;
    const second = await get(app.base, '/api/media/local-file-1/thumb');
    assert.equal(second.status, 200);
    assert.deepEqual(second.bytes, JPEG_A);
    assert.equal(state.thumbUrls.length + state.metaCalls, googleCallsAfterFirst, 'second request must be served from cache');

    // 文件内容变了（修改时间和 MD5 变化）：缓存失效，重新向 Google 取 / content changed: cache invalid, refetch.
    app.ctx.db.prepare("UPDATE files SET modified_time = '2026-12-05T00:00:00.000Z', md5_checksum = 'ffffffffffffffffffffffffffffffff' WHERE id = 'local-file-1'").run();
    state.image = JPEG_B;
    const third = await get(app.base, '/api/media/local-file-1/thumb');
    assert.deepEqual(third.bytes, JPEG_B);
    assert.equal(state.metaCalls, 2);
  } finally {
    await app.close();
  }
});

test('google file without a thumbnail returns the placeholder, and the placeholder is not cached', async () => {
  const mock = createMockGoogle();
  const state = { thumbUrls: [], metaCalls: 0, version: 1, image: JPEG_A, noThumb: true };
  const app = await startApp({ fetchImpl: wrap(mock, state) });
  try {
    mountGoogle(app.ctx);
    const res = await get(app.base, '/api/media/local-file-1/thumb');
    assert.equal(res.status, 200);
    assert.match(res.type, /svg/);
    assert.equal(fs.existsSync(path.join(app.ctx.config.dataDir, 'thumb-cache', 'local-file-1.json')), false);
    state.noThumb = false;
    const again = await get(app.base, '/api/media/local-file-1/thumb');
    assert.deepEqual(again.bytes, JPEG_A);
  } finally {
    await app.close();
  }
});

test('demo drive thumbnails still work', async () => {
  const app = await startApp();
  try {
    const lib = await (await fetch(app.base + '/api/library')).json();
    const items = lib.files || [];
    const item = items.find((i) => i.thumbUrl);
    assert.ok(item, 'demo library has a thumbnail');
    const res = await get(app.base, item.thumbUrl);
    assert.equal(res.status, 200);
    assert.match(res.type, /^image\//);
  } finally {
    await app.close();
  }
});
