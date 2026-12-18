import crypto from 'node:crypto';
import { getSetting, setSetting } from '../db.js';
import { exchangeAuthCode } from '../google/oauth.js';
import { assertDate, assertStatus, GOOGLE_COLORS, httpError, maskSecret, newId, nowIso } from '../util.js';
import { dedupeSummary } from './dedupe.js';
import { isDemoEnabled, listDrives, listLibrary, mustDrive, presentDrive } from './library.js';
import { syncDrive } from './sync.js';

export function oauthPublic(db, config, redirectUri) {
  const clientId = getSetting(db, 'google_client_id') || config.googleClientId || '';
  const clientSecret = getSetting(db, 'google_client_secret') || config.googleClientSecret || '';
  return {
    configured: Boolean(clientId && clientSecret),
    clientIdMasked: maskSecret(clientId),
    redirectUri,
  };
}

export function saveGoogleApp(db, clientId, clientSecret) {
  const id = String(clientId || '').trim();
  const secret = String(clientSecret || '').trim();
  if (!id || !secret) {
    throw httpError(400, 'invalid_oauth', 'Client ID and client secret are both required.');
  }
  setSetting(db, 'google_client_id', id);
  setSetting(db, 'google_client_secret', secret);
  return { configured: true, clientIdMasked: maskSecret(id) };
}

export function setDemoEnabled(db, enabled) {
  setSetting(db, 'demo_enabled', enabled ? '1' : '0');
  return isDemoEnabled(db);
}

export function updateDrive(db, id, patch) {
  const drive = mustDrive(db, id);
  const status = patch.status == null ? drive.status : assertStatus(patch.status);
  const expiresAt = patch.expiresAt === undefined ? drive.expires_at : assertDate(patch.expiresAt);
  let label = drive.label;
  if (patch.label != null) {
    label = String(patch.label).trim();
    if (!label || label.length > 80) throw httpError(400, 'invalid_label', 'Drive name must be 1–80 characters.');
  }
  db.prepare(`
    UPDATE drives SET status = ?, expires_at = ?, label = ?, updated_at = ? WHERE id = ?
  `).run(status, expiresAt, label, nowIso(), id);
  return presentDrive(mustDrive(db, id), countFiles(db, id));
}

export function evacuateDrive(db, id) {
  mustDrive(db, id);
  db.prepare(`
    UPDATE drives SET status = 'evacuate', updated_at = ? WHERE id = ?
  `).run(nowIso(), id);
  return presentDrive(mustDrive(db, id), countFiles(db, id));
}

export function disconnectDrive(db, id) {
  const drive = mustDrive(db, id);
  if (drive.provider === 'demo') {
    throw httpError(400, 'demo_drive', 'Turn demo mode off to hide the sample drives.');
  }
  db.prepare('DELETE FROM drives WHERE id = ?').run(id);
  return { id, disconnected: true };
}

export function createOAuthState(db) {
  const state = crypto.randomBytes(24).toString('hex');
  const cutoff = Date.now() - 15 * 60 * 1000;
  db.prepare('DELETE FROM oauth_states WHERE created_ms < ?').run(cutoff);
  db.prepare('INSERT INTO oauth_states (state, created_ms) VALUES (?, ?)').run(state, Date.now());
  return state;
}

export function consumeOAuthState(db, state) {
  if (!state) return false;
  const row = db.prepare('SELECT created_ms FROM oauth_states WHERE state = ?').get(state);
  db.prepare('DELETE FROM oauth_states WHERE state = ?').run(state);
  if (!row) return false;
  return Date.now() - row.created_ms < 15 * 60 * 1000;
}

export async function connectGoogleAccount(ctx, { code, redirectUri }) {
  const clientId = getSetting(ctx.db, 'google_client_id') || ctx.config.googleClientId;
  const clientSecret = getSetting(ctx.db, 'google_client_secret') || ctx.config.googleClientSecret;
  if (!clientId || !clientSecret) {
    throw httpError(400, 'oauth_not_configured', 'Save a Google OAuth client before connecting.');
  }
  const tokens = await exchangeAuthCode(ctx.fetchImpl, { clientId, clientSecret, code, redirectUri });
  const driveId = `gd_${newId()}`;
  const now = nowIso();
  const expiryMs = Date.now() + (Number(tokens.expires_in) || 3600) * 1000;
  ctx.db.prepare(`
    INSERT INTO drives (
      id, provider, account_key, label, email, color, status, expires_at,
      quota_bytes, used_bytes, created_at, updated_at
    ) VALUES (?, 'googleDrive', ?, ?, ?, ?, 'active', NULL, NULL, NULL, ?, ?)
  `).run(driveId, 'pending', 'Google Drive', 'pending@accounts.google.com', nextColor(ctx.db), now, now);
  ctx.db.prepare(`
    INSERT INTO oauth_tokens (drive_id, access_token, refresh_token, expiry_ms)
    VALUES (?, ?, ?, ?)
  `).run(driveId, tokens.access_token, tokens.refresh_token || null, expiryMs);

  const adapter = ctx.registry.get('googleDrive');
  let profile;
  try {
    profile = await adapter.getQuota({ id: driveId, email: '', label: 'Google Drive' });
  } catch (error) {
    ctx.db.prepare('DELETE FROM drives WHERE id = ?').run(driveId);
    throw error;
  }
  const email = profile.email || `drive-${driveId}@accounts.google.com`;
  const existing = ctx.db.prepare(`
    SELECT id FROM drives WHERE provider = 'googleDrive' AND email = ? AND id != ?
  `).get(email, driveId);
  if (existing) {
    ctx.db.prepare(`
      INSERT INTO oauth_tokens (drive_id, access_token, refresh_token, expiry_ms)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(drive_id) DO UPDATE SET
        access_token = excluded.access_token,
        refresh_token = COALESCE(excluded.refresh_token, oauth_tokens.refresh_token),
        expiry_ms = excluded.expiry_ms
    `).run(existing.id, tokens.access_token, tokens.refresh_token || null, expiryMs);
    ctx.db.prepare('DELETE FROM drives WHERE id = ?').run(driveId);
    const drive = mustDrive(ctx.db, existing.id);
    await syncDrive(ctx, drive);
    return presentDrive(mustDrive(ctx.db, existing.id), countFiles(ctx.db, existing.id));
  }

  const label = profile.displayName || email.split('@')[0] || 'Google Drive';
  ctx.db.prepare(`
    UPDATE drives
    SET account_key = ?, email = ?, label = ?, quota_bytes = ?, used_bytes = ?, updated_at = ?
    WHERE id = ?
  `).run(email, email, label, profile.limitBytes, profile.usedBytes, nowIso(), driveId);
  await syncDrive(ctx, mustDrive(ctx.db, driveId));
  return presentDrive(mustDrive(ctx.db, driveId), countFiles(ctx.db, driveId));
}

export function bootstrap(db) {
  const demoEnabled = isDemoEnabled(db);
  const drives = listDrives(db, { includeDemo: demoEnabled });
  const library = listLibrary(db);
  const dupes = dedupeSummary(db);
  return {
    app: { name: 'FriendDrive', version: '1.0.0' },
    demoEnabled,
    drives,
    libraryCount: library.length,
    duplicateGroups: dupes.groupCount,
    reclaimableBytes: dupes.reclaimableBytes,
  };
}

function countFiles(db, driveId) {
  return db.prepare('SELECT COUNT(*) AS n FROM files WHERE drive_id = ? AND trashed = 0').get(driveId).n;
}

function nextColor(db) {
  const count = db.prepare(`SELECT COUNT(*) AS n FROM drives WHERE provider = 'googleDrive'`).get().n;
  return GOOGLE_COLORS[count % GOOGLE_COLORS.length];
}
