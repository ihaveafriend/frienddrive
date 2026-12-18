import { getSetting } from '../db.js';
import { httpError } from '../util.js';

const FILE_SELECT = `
  f.id, f.drive_id, f.file_id, f.name, f.mime_type, f.size_bytes, f.md5_checksum,
  f.thumbnail_link, f.video_duration_ms, f.modified_time, f.parents, f.trashed, f.media_kind,
  d.label AS drive_label, d.color AS drive_color, d.status AS drive_status,
  d.provider AS drive_provider, d.email AS drive_email, d.quota_bytes, d.used_bytes
`;

export function isDemoEnabled(db) {
  return getSetting(db, 'demo_enabled') !== '0';
}

export function visibilitySql(demoEnabled) {
  return demoEnabled ? '1 = 1' : "d.provider != 'demo'";
}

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

export function getDriveRow(db, id) {
  return db.prepare('SELECT * FROM drives WHERE id = ?').get(id) || null;
}

export function mustDrive(db, id) {
  const drive = getDriveRow(db, id);
  if (!drive) throw httpError(404, 'not_found', 'Drive was not found.');
  return drive;
}

export function getFileRow(db, id) {
  return db.prepare(`
    SELECT ${FILE_SELECT}
    FROM files f
    JOIN drives d ON d.id = f.drive_id
    WHERE f.id = ?
  `).get(id) || null;
}

export function mustFile(db, id) {
  const file = getFileRow(db, id);
  if (!file || file.trashed) throw httpError(404, 'not_found', 'File was not found.');
  return file;
}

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

export function listLibrary(db) {
  return queryFiles(db, {
    where: "f.media_kind IN ('photo', 'video')",
    order: 'f.modified_time DESC, f.name ASC',
    params: {},
  });
}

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
