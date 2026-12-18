import assert from 'node:assert/strict';
import test from 'node:test';
import { setSetting } from '../src/db.js';
import { transferFile } from '../src/services/mutate.js';
import { nowIso } from '../src/util.js';
import { makeContext } from './helpers.js';
import { createMockGoogle } from './mock-google.js';

function mountPair(ctx, { expired }) {
  setSetting(ctx.db, 'google_client_id', 'test-client-id');
  setSetting(ctx.db, 'google_client_secret', 'test-client-secret');
  const now = nowIso();
  const insert = ctx.db.prepare(`
    INSERT INTO drives (
      id, provider, account_key, label, email, color, status, expires_at,
      quota_bytes, used_bytes, created_at, updated_at
    ) VALUES (?, 'googleDrive', ?, ?, ?, '#0A84FF', 'active', NULL, 1000, 10, ?, ?)
  `);
  insert.run('drive-a', 'a@example.com', 'Account A', 'a@example.com', now, now);
  insert.run('drive-b', 'b@example.com', 'Account B', 'b@example.com', now, now);
  const expiry = expired ? 1 : Date.now() + 3_600_000;
  const token = ctx.db.prepare(`
    INSERT INTO oauth_tokens (drive_id, access_token, refresh_token, expiry_ms)
    VALUES (?, ?, ?, ?)
  `);
  token.run('drive-a', expired ? 'stale-a' : 'access-a', 'refresh-a', expiry);
  token.run('drive-b', expired ? 'stale-b' : 'access-b', 'refresh-b', expiry);
  ctx.db.prepare(`
    INSERT INTO files (
      id, drive_id, file_id, name, mime_type, size_bytes, md5_checksum, thumbnail_link,
      video_duration_ms, modified_time, parents, trashed, media_kind
    ) VALUES (
      'local-file-1', 'drive-a', 'file-1', 'Iceland 4K.mp4', 'video/mp4', 8600,
      'abc123abc123abc123abc123abc123ab', 'https://thumb.example/file-1.jpg',
      8000, '2026-12-01T00:00:00.000Z', '["root"]', 0, 'video'
    )
  `).run();
}

function transferOps(calls) {
  return calls.filter((call) => !['list', 'about', 'thumb'].includes(call.kind));
}

test('google A to B transfer shares, copies on the server, verifies size, trashes, and revokes', async () => {
  const mock = createMockGoogle();
  const ctx = await makeContext({ fetchImpl: mock.fetchImpl });
  mountPair(ctx, { expired: true });

  const result = await transferFile(ctx, { fileLocalId: 'local-file-1', targetDriveId: 'drive-b' });
  assert.equal(result.copiedFileId.startsWith('copy-'), true);
  assert.equal(result.sizeBytes, 8600);

  const ops = transferOps(mock.calls);
  assert.deepEqual(ops.map((call) => call.kind), [
    'refresh', 'get', 'share', 'refresh', 'copy', 'get', 'trash', 'revoke',
  ], JSON.stringify(ops, null, 2));
  assert.equal(ops[0].account, 'a');
  assert.equal(ops[2].email, 'b@example.com');
  assert.equal(ops[2].role, 'reader');
  assert.equal(ops[2].sendNotificationEmail, 'false');
  assert.equal(ops[3].account, 'b');
  assert.equal(ops[4].supportsAllDrives, 'true');
  assert.equal(ops[6].fileId, 'file-1');
  assert.equal(ops[6].account, 'a');
  assert.equal(ops[7].permissionId, ops[2].permissionId);

  const source = ctx.db.prepare(`SELECT trashed FROM files WHERE id = 'local-file-1'`).get();
  assert.equal(source.trashed, 1);
  const copied = ctx.db.prepare(`
    SELECT name, size_bytes, md5_checksum FROM files WHERE drive_id = 'drive-b' AND trashed = 0
  `).all();
  assert.equal(copied.length, 1);
  assert.equal(copied[0].name, 'Iceland 4K.mp4');
  assert.equal(copied[0].size_bytes, 8600);
  assert.equal(mock.files.get('file-1').trashed, true);
  assert.equal(mock.permissions.length, 0);
  ctx.db.close();
});

test('size mismatch keeps the original, trashes the bad copy, and revokes the share', async () => {
  const mock = createMockGoogle({ corruptCopy: true });
  const ctx = await makeContext({ fetchImpl: mock.fetchImpl });
  mountPair(ctx, { expired: true });

  await assert.rejects(
    () => transferFile(ctx, { fileLocalId: 'local-file-1', targetDriveId: 'drive-b' }),
    (error) => error.code === 'size_mismatch',
  );

  const ops = transferOps(mock.calls);
  assert.deepEqual(ops.map((call) => call.kind), [
    'refresh', 'get', 'share', 'refresh', 'copy', 'get', 'trash', 'revoke',
  ]);
  assert.notEqual(ops[6].fileId, 'file-1');
  assert.equal(ops[6].account, 'b');
  assert.equal(mock.files.get('file-1').trashed, false);
  assert.equal(mock.files.get(ops[6].fileId).trashed, true);
  assert.equal(ctx.db.prepare(`SELECT trashed FROM files WHERE id = 'local-file-1'`).get().trashed, 0);
  assert.equal(mock.permissions.length, 0);
  ctx.db.close();
});

test('a failed share does not trash the source file', async () => {
  const mock = createMockGoogle({ failShare: true });
  const ctx = await makeContext({ fetchImpl: mock.fetchImpl });
  mountPair(ctx, { expired: false });

  await assert.rejects(
    () => transferFile(ctx, { fileLocalId: 'local-file-1', targetDriveId: 'drive-b' }),
    (error) => error.code === 'google_api',
  );
  assert.equal(mock.calls.some((call) => call.kind === 'copy' || call.kind === 'trash'), false);
  assert.equal(mock.files.get('file-1').trashed, false);
  ctx.db.close();
});
