import assert from 'node:assert/strict';
import test from 'node:test';
import { ADAPTER_METHODS, assertAdapter } from '../src/adapters/interface.js';
import { setSetting } from '../src/db.js';
import { nowIso } from '../src/util.js';
import { makeContext } from './helpers.js';
import { createMockGoogle } from './mock-google.js';

async function drain(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}

function mountGoogle(ctx) {
  setSetting(ctx.db, 'google_client_id', 'test-client-id');
  setSetting(ctx.db, 'google_client_secret', 'test-client-secret');
  const now = nowIso();
  const insert = ctx.db.prepare(`
    INSERT INTO drives (
      id, provider, account_key, label, email, color, status, expires_at,
      quota_bytes, used_bytes, created_at, updated_at
    ) VALUES (?, 'googleDrive', ?, ?, ?, ?, 'active', NULL, 100, 10, ?, ?)
  `);
  insert.run('drive-a', 'a@example.com', 'Account A', 'a@example.com', '#0A84FF', now, now);
  insert.run('drive-b', 'b@example.com', 'Account B', 'b@example.com', '#30D158', now, now);
  const token = ctx.db.prepare(`
    INSERT INTO oauth_tokens (drive_id, access_token, refresh_token, expiry_ms)
    VALUES (?, ?, ?, ?)
  `);
  const expiry = Date.now() + 3_600_000;
  token.run('drive-a', 'access-a', 'refresh-a', expiry);
  token.run('drive-b', 'access-b', 'refresh-b', expiry);
}

async function exercise(adapter) {
  assert.equal(typeof adapter.id, 'string');
  assert.equal(typeof adapter.displayName, 'string');
  for (const method of ADAPTER_METHODS) assert.equal(typeof adapter[method], 'function');

  const accounts = await adapter.listAccounts();
  assert.ok(accounts.length >= 2);
  const owner = accounts[0];
  const other = accounts[1];
  const page = await adapter.listFiles(owner);
  assert.ok(page.files.length >= 1);
  const file = page.files.find((item) => item.md5Checksum && item.sizeBytes > 0);
  assert.ok(file);
  for (const key of ['fileId', 'name', 'mimeType', 'sizeBytes', 'md5Checksum', 'thumbnailLink', 'videoDurationMs', 'modifiedTime', 'parents']) {
    assert.ok(Object.hasOwn(file, key), `${adapter.id} file missing ${key}`);
  }
  assert.ok(Array.isArray(file.parents));

  const quota = await adapter.getQuota(owner);
  assert.equal(typeof quota.usedBytes, 'number');
  assert.ok(quota.limitBytes == null || typeof quota.limitBytes === 'number');

  const refreshed = await adapter.refreshToken(owner);
  assert.equal(typeof refreshed.accessToken, 'string');
  assert.ok(refreshed.accessToken.length > 0);

  const loaded = await adapter.getFile(owner, file.fileId);
  assert.equal(loaded.fileId, file.fileId);
  assert.equal(Number(loaded.sizeBytes), Number(file.sizeBytes));

  const streamable = page.files.find((item) => item.mimeType.startsWith('image/') || item.mimeType.startsWith('video/')) || file;
  if (streamable.thumbnailLink) {
    const thumb = await adapter.getThumbnail(owner, streamable);
    const bytes = await drain(thumb.stream);
    assert.equal(bytes[0], 0xff);
    assert.equal(bytes[1], 0xd8);
  }
  if (streamable.mimeType.startsWith('image/') || streamable.mimeType.startsWith('video/')) {
    const ranged = await adapter.openReadStream(owner, streamable, 'bytes=0-15');
    assert.equal(ranged.statusCode, 206);
    assert.match(ranged.contentRange, /^bytes 0-15\//);
    const slice = await drain(ranged.stream);
    assert.equal(slice.length, 16);
  }

  const permission = await adapter.shareFile(owner, file.fileId, other.email, 'reader');
  assert.equal(typeof permission.permissionId, 'string');
  const copied = await adapter.copyFile(other, file.fileId, { name: file.name });
  assert.equal(Number(copied.sizeBytes), Number(file.sizeBytes));
  const verified = await adapter.getFile(other, copied.fileId);
  assert.equal(Number(verified.sizeBytes), Number(file.sizeBytes));
  await adapter.trashFile(other, copied.fileId);
  const trashed = await adapter.getFile(other, copied.fileId);
  assert.equal(trashed.trashed, true);
  await adapter.revokePermission(owner, file.fileId, permission.permissionId);
}

test('rejects an adapter that does not implement the contract', () => {
  assert.throws(() => assertAdapter({ id: 'dropbox', displayName: 'Dropbox', listAccounts() {} }));
});

test('demo adapter satisfies the storage contract', async () => {
  const ctx = await makeContext();
  await exercise(ctx.registry.get('demo'));
  ctx.db.close();
});

test('google drive adapter satisfies the storage contract against a mocked API', async () => {
  const mock = createMockGoogle();
  const ctx = await makeContext({ fetchImpl: mock.fetchImpl });
  mountGoogle(ctx);
  await exercise(ctx.registry.get('googleDrive'));
  const ranged = mock.calls.find((call) => call.kind === 'stream');
  assert.equal(ranged.range, 'bytes=0-15');
  assert.ok(mock.calls.some((call) => call.kind === 'refresh'));
  ctx.db.close();
});
