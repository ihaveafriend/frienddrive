/**
* 职责：只读查询层：从 SQLite 索引读取文件和网盘，并转换成前端使用的 camelCase 对象。
* Purpose: read-only query layer: read files/drives from the SQLite index and present them as camelCase objects for the UI.
* 依赖 / Dependencies: db.js (getSetting), util.js (httpError).
* 约束：所有列表都排除 trashed=1，并遵守演示模式可见性（demo 关闭时隐藏 provider='demo'）。
* Invariants: every list excludes trashed=1 and respects demo visibility (provider='demo' hidden when demo mode is off).
* 注意：前端通过 thumbUrl/streamUrl 访问媒体，不要把远程 thumbnailLink 直接给浏览器（需要令牌）。
* Note: the UI loads media via thumbUrl/streamUrl; never expose remote thumbnailLink (it needs a token).
*/
import { getSetting } from '../db.js';
import { httpError } from '../util.js';

/** 文件 + 所属网盘的公共查询列 / Common select columns: file plus its drive. */
const FILE_SELECT = `
  f.id, f.drive_id, f.file_id, f.name, f.mime_type, f.size_bytes, f.md5_checksum,
  f.thumbnail_link, f.video_duration_ms, f.modified_time, f.parents, f.trashed, f.media_kind,
  d.label AS drive_label, d.color AS drive_color, d.status AS drive_status,
  d.provider AS drive_provider, d.email AS drive_email, d.quota_bytes, d.used_bytes
`;

/** 演示模式是否开启（默认开启，只有显式 '0' 才关闭）。/ Whether demo mode is on (on by default; only '0' disables). */
export function isDemoEnabled(db) {
  return getSetting(db, 'demo_enabled') !== '0';
}

/** 返回演示可见性的 SQL 片段；dedupe 会对别名 d. 做替换，改别名时要同步。/ SQL fragment for demo visibility; dedupe rewrites the 'd.' alias, keep them aligned. */
export function visibilitySql(demoEnabled) {
  return demoEnabled ? '1 = 1' : "d.provider != 'demo'";
}

/**
* 索引行 → 前端文件对象：补上 freeBytes、thumbUrl、streamUrl，解析 parents JSON。
* Index row -> UI file object: adds freeBytes, thumbUrl, streamUrl and parses parents JSON.
*/
export function presentFile(row) {
  const quotaBytes = row.quota_bytes == null ? null : Number(row.quota_bytes);
  const usedBytes = row.used_bytes == null ? null : Number(row.used_bytes);
  return {
    id: row.id,
    driveId: row.drive_id,
    fileId: row.file_id,
    name: row.name,
    mimeType: row.mime_type,
    sizeBytes: Number(row.size_bytes) || 0,
    md5Checksum: row.md5_checksum,
    thumbnailLink: row.thumbnail_link,
    videoDurationMs: row.video_duration_ms == null ? null : Number(row.video_duration_ms),
    modifiedTime: row.modified_time,
    parents: JSON.parse(row.parents || '[]'),
    mediaKind: row.media_kind,
    driveLabel: row.drive_label,
    driveColor: row.drive_color,
    driveStatus: row.drive_status,
    driveProvider: row.drive_provider,
    driveEmail: row.drive_email,
    quotaBytes,
    usedBytes,
    freeBytes: quotaBytes == null || usedBytes == null ? null : Math.max(0, quotaBytes - usedBytes),
    thumbUrl: `/api/media/${row.id}/thumb`,
    streamUrl: `/api/media/${row.id}/stream`,
  };
}

/** 网盘行 → 前端网盘对象（含 fileCount、freeBytes）。/ Drive row -> UI drive object (fileCount, freeBytes). */
export function presentDrive(row, fileCount = 0) {
  const quotaBytes = row.quota_bytes == null ? null : Number(row.quota_bytes);
  const usedBytes = row.used_bytes == null ? null : Number(row.used_bytes);
  return {
    id: row.id,
    provider: row.provider,
    label: row.label,
    email: row.email,
    color: row.color,
    status: row.status,
    expiresAt: row.expires_at,
    quotaBytes,
    usedBytes,
    freeBytes: quotaBytes == null || usedBytes == null ? null : Math.max(0, quotaBytes - usedBytes),
    fileCount,
  };
}

/**
* 列出网盘及未删除文件数；演示盘按固定顺序排前面。/ List drives with non-trashed file counts; demo drives first in fixed order.
*/
export function listDrives(db, { includeDemo = true } = {}) {
  const rows = db.prepare(`
    SELECT d.*, (
      SELECT COUNT(*) FROM files f WHERE f.drive_id = d.id AND f.trashed = 0
    ) AS file_count
    FROM drives d
    ${includeDemo ? '' : "WHERE d.provider != 'demo'"}
    ORDER BY CASE d.id
      WHEN 'demo-main' THEN 1
      WHEN 'demo-pro-a' THEN 2
      WHEN 'demo-pro-b' THEN 3
      WHEN 'demo-legacy' THEN 4
      ELSE 5
    END, d.created_at
  `).all();
  return rows.map((row) => presentDrive(row, row.file_count));
}

/** 按 ID 取网盘行或 null。/ Get a drive row or null. */
export function getDriveRow(db, id) {
  return db.prepare('SELECT * FROM drives WHERE id = ?').get(id) || null;
}

/** 按 ID 取网盘行，不存在抛 404。/ Get a drive row or throw 404. */
export function mustDrive(db, id) {
  const drive = getDriveRow(db, id);
  if (!drive) throw httpError(404, 'not_found', 'Drive was not found.');
  return drive;
}

/** 按本地 ID 取文件行（含已删除，含网盘字段）或 null。/ Get a file row by local id (incl. trashed, with drive columns) or null. */
export function getFileRow(db, id) {
  return db.prepare(`
    SELECT ${FILE_SELECT}
    FROM files f
    JOIN drives d ON d.id = f.drive_id
    WHERE f.id = ?
  `).get(id) || null;
}

/** 取文件行，不存在或已删除抛 404。/ Get a file row; throws 404 if missing or trashed. */
export function mustFile(db, id) {
  const file = getFileRow(db, id);
  if (!file || file.trashed) throw httpError(404, 'not_found', 'File was not found.');
  return file;
}

/** 公共文件查询：排除已删除、应用演示可见性、拼接调用方的 where/order。/ Shared file query: exclude trashed, apply demo visibility, add caller's where/order. */
function queryFiles(db, { where, order, params }) {
  const demoEnabled = isDemoEnabled(db);
  const statement = db.prepare(`
    SELECT ${FILE_SELECT}
    FROM files f
    JOIN drives d ON d.id = f.drive_id
    WHERE f.trashed = 0 AND ${visibilitySql(demoEnabled)} AND ${where}
    ORDER BY ${order}
  `);
  const rows = Object.keys(params).length ? statement.all(params) : statement.all();
  return rows.map(presentFile);
}

/** 相册：只含照片和视频，按修改时间倒序。/ Photos tab: photos and videos only, newest modified first. */
export function listLibrary(db) {
  return queryFiles(db, {
    where: "f.media_kind IN ('photo', 'video')",
    order: 'f.modified_time DESC, f.name ASC',
    params: {},
  });
}

/**
* 大文件排行：跨盘按大小倒序，可按 driveId 和 kind(video/photo/other) 筛选。
* Large-file leaderboard: all drives, largest first, optional driveId and kind filters.
*/
export function listLargeFiles(db, { driveId = '', kind = 'all' } = {}) {
  const clauses = ['1 = 1'];
  const params = {};
  if (driveId) {
    clauses.push('f.drive_id = @driveId');
    params.driveId = driveId;
  }
  if (kind && kind !== 'all') {
    clauses.push('f.media_kind = @kind');
    params.kind = kind;
  }
  return queryFiles(db, {
    where: clauses.join(' AND '),
    order: 'f.size_bytes DESC, f.modified_time DESC, f.name ASC',
    params,
  });
}
