/**
* 职责：网盘管理与 Google 连接：OAuth 客户端保存、演示开关、状态/到期日/名称修改、迁出标记、断开、OAuth 回调落库、首页汇总。
* Purpose: drive management and Google connection: save OAuth client, demo toggle, edit status/expiry/label, evacuate flag, disconnect, persist OAuth callback, bootstrap summary.
* 依赖 / Dependencies: db.js, google/oauth.js, util.js, dedupe.js, library.js, sync.js.
* 约束：client secret 永不返回前端，只返回打码后的 clientId；断开只删本地记录和令牌（级联），不动远端文件。
* Invariants: the client secret is never returned, only a masked clientId; disconnect deletes local rows/tokens (cascade) and never touches remote files.
*/
import crypto from 'node:crypto';
import { getSetting, setSetting } from '../db.js';
import { exchangeAuthCode } from '../google/oauth.js';
import { assertDate, assertStatus, GOOGLE_COLORS, httpError, maskSecret, newId, nowIso } from '../util.js';
import { dedupeSummary } from './dedupe.js';
import { isDemoEnabled, listDrives, listLibrary, mustDrive, presentDrive } from './library.js';
import { syncDrive } from './sync.js';

/** 前端可见的 OAuth 配置：是否已配置、打码 clientId、回调地址。/ UI-safe OAuth info: configured flag, masked clientId, redirect URI. */
export function oauthPublic(db, config, redirectUri) {
  const clientId = getSetting(db, 'google_client_id') || config.googleClientId || '';
  const clientSecret = getSetting(db, 'google_client_secret') || config.googleClientSecret || '';
  return {
    configured: Boolean(clientId && clientSecret),
    clientIdMasked: maskSecret(clientId),
    redirectUri,
  };
}

/** 保存用户自己的 Google OAuth 客户端到 settings；两者必填。/ Save the user's Google OAuth client to settings; both required. */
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

/** 开关演示模式（只隐藏，不删除演示数据）。/ Toggle demo mode (hides, never deletes demo data). */
export function setDemoEnabled(db, enabled) {
  setSetting(db, 'demo_enabled', enabled ? '1' : '0');
  return isDemoEnabled(db);
}

/**
* 修改网盘状态/到期日/名称；未提供的字段保持不变。/ Update drive status/expiry/label; omitted fields stay unchanged.
* expiresAt === undefined 表示不改，'' 或 null 表示清空。/ expiresAt undefined = keep, '' or null = clear.
*/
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

/** “迁出此盘”：把状态设为 evacuate（不移动文件，只是标记）。/ 'Evacuate': set status to evacuate (a flag only, moves nothing). */
export function evacuateDrive(db, id) {
  mustDrive(db, id);
  db.prepare(`
    UPDATE drives SET status = 'evacuate', updated_at = ? WHERE id = ?
  `).run(nowIso(), id);
  return presentDrive(mustDrive(db, id), countFiles(db, id));
}

/** 断开网盘：删除 drives 行，令牌级联删除；演示盘不允许断开。/ Disconnect: delete the drives row, tokens cascade; demo drives cannot be disconnected. */
export function disconnectDrive(db, id) {
  const drive = mustDrive(db, id);
  if (drive.provider === 'demo') {
    throw httpError(400, 'demo_drive', 'Turn demo mode off to hide the sample drives.');
  }
  db.prepare('DELETE FROM drives WHERE id = ?').run(id);
  return { id, disconnected: true };
}

/** 生成 OAuth state 并清理 15 分钟前的旧值。/ Create an OAuth state and purge values older than 15 minutes. */
export function createOAuthState(db) {
  const state = crypto.randomBytes(24).toString('hex');
  const cutoff = Date.now() - 15 * 60 * 1000;
  db.prepare('DELETE FROM oauth_states WHERE created_ms < ?').run(cutoff);
  db.prepare('INSERT INTO oauth_states (state, created_ms) VALUES (?, ?)').run(state, Date.now());
  return state;
}

/** 校验并一次性消费 state（无论成败都删除）。/ Validate and consume a state once (deleted either way). */
export function consumeOAuthState(db, state) {
  if (!state) return false;
  const row = db.prepare('SELECT created_ms FROM oauth_states WHERE state = ?').get(state);
  db.prepare('DELETE FROM oauth_states WHERE state = ?').run(state);
  if (!row) return false;
  return Date.now() - row.created_ms < 15 * 60 * 1000;
}

/**
* OAuth 回调：授权码换令牌 → 先插入占位网盘和令牌 → 调 about 获取邮箱 → 若该邮箱已连接则更新旧盘令牌并删占位行，否则补全信息 → 同步。
* OAuth callback: exchange code -> insert placeholder drive + tokens -> call about for email -> if already connected, update old tokens and drop placeholder, else fill details -> sync.
* 原因：必须先有 drive 行才能存令牌，而邮箱要拿到令牌后才能查询。/ Why: tokens need a drive row first, but the email is only known after tokens exist.
* 读取资料失败时删除占位行，避免留下 pending 垃圾。/ If the profile lookup fails the placeholder is deleted to avoid pending junk.
*/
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

/** 首页汇总：演示开关、网盘列表、相册数量、重复组数、可回收空间。/ Bootstrap summary: demo flag, drives, library count, duplicate groups, reclaimable bytes. */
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

/** 某盘未删除文件数 / Non-trashed file count of a drive. */
function countFiles(db, driveId) {
  return db.prepare('SELECT COUNT(*) AS n FROM files WHERE drive_id = ? AND trashed = 0').get(driveId).n;
}

/** 按已连接 Google 盘数量轮流取颜色 / Pick a color by cycling over connected Google drives. */
function nextColor(db) {
  const count = db.prepare(`SELECT COUNT(*) AS n FROM drives WHERE provider = 'googleDrive'`).get().n;
  return GOOGLE_COLORS[count % GOOGLE_COLORS.length];
}
