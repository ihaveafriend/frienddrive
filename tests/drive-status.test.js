import assert from 'node:assert/strict';
import test from 'node:test';
import { migrate, openDatabase } from '../src/db.js';
import { evacuateDrive, setDemoEnabled, updateDrive } from '../src/services/drives.js';
import { listDrives } from '../src/services/library.js';
import { makeContext } from './helpers.js';

test('drive status, expiry, and evacuate shortcut persist', async () => {
  const ctx = await makeContext();
  const updated = updateDrive(ctx.db, 'demo-legacy', {
    status: 'pro_ended',
    expiresAt: '2026-01-15',
  });
  assert.equal(updated.status, 'pro_ended');
  assert.equal(updated.expiresAt, '2026-01-15');

  const evacuated = evacuateDrive(ctx.db, 'demo-pro-b');
  assert.equal(evacuated.status, 'evacuate');
  assert.equal(evacuated.expiresAt, ctx.db.prepare('SELECT expires_at FROM drives WHERE id = ?').get('demo-pro-b').expires_at);

  assert.throws(() => updateDrive(ctx.db, 'demo-main', { status: 'paused' }), /Unknown drive status/);
  assert.throws(() => updateDrive(ctx.db, 'demo-main', { expiresAt: 'tomorrow' }), /YYYY-MM-DD/);

  const databasePath = ctx.config.databasePath;
  ctx.db.close();
  const reopened = openDatabase(databasePath);
  migrate(reopened);
  const legacy = reopened.prepare('SELECT status, expires_at FROM drives WHERE id = ?').get('demo-legacy');
  const proB = reopened.prepare('SELECT status FROM drives WHERE id = ?').get('demo-pro-b');
  assert.equal(legacy.status, 'pro_ended');
  assert.equal(legacy.expires_at, '2026-01-15');
  assert.equal(proB.status, 'evacuate');
  reopened.close();
});

test('demo mode hides sample drives without deleting them', async () => {
  const ctx = await makeContext();
  assert.equal(listDrives(ctx.db, { includeDemo: true }).length, 4);
  setDemoEnabled(ctx.db, false);
  assert.equal(listDrives(ctx.db, { includeDemo: false }).length, 0);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM drives').get().n, 4);
  setDemoEnabled(ctx.db, true);
  assert.equal(listDrives(ctx.db, { includeDemo: true }).length, 4);
  ctx.db.close();
});
