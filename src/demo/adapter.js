import fs from 'node:fs';
import { Readable } from 'node:stream';
import { contentTypeForKey, httpError, newId, openLocalRange, resolveAsset } from '../util.js';

function rowToRemote(row) {
  return {
    fileId: row.file_id,
    name: row.name,
    mimeType: row.mime_type,
    sizeBytes: row.size_bytes,
    md5Checksum: row.md5_checksum,
    thumbnailLink: row.thumbnail_key ? `demo://thumb/${row.thumbnail_key}` : null,
    videoDurationMs: row.video_duration_ms,
    modifiedTime: row.modified_time,
    parents: JSON.parse(row.parents || '[]'),
    trashed: Boolean(row.trashed),
  };
}

export class DemoAdapter {
  id = 'demo';
  displayName = 'Demo';

  constructor({ db, assetsDir }) {
    this.db = db;
    this.assetsDir = assetsDir;
  }

  async listAccounts() {
    return this.db.prepare(`
      SELECT drive_id AS id, email, label
      FROM demo_accounts
      ORDER BY drive_id
    `).all();
  }

  async refreshToken(account) {
    return {
      accessToken: `demo-${account.id}`,
      refreshToken: `demo-refresh-${account.id}`,
      expiresIn: 3600,
    };
  }

  async listFiles(account) {
    const rows = this.db.prepare(`
      SELECT * FROM demo_objects
      WHERE drive_id = ? AND trashed = 0
      ORDER BY modified_time DESC
    `).all(account.id);
    return { files: rows.map(rowToRemote), nextPageToken: null };
  }

  async getFile(account, fileId) {
    const owned = this.db.prepare(`
      SELECT * FROM demo_objects WHERE drive_id = ? AND file_id = ?
    `).get(account.id, fileId);
    if (owned) return rowToRemote(owned);

    const shared = this.db.prepare(`
      SELECT o.*
      FROM demo_objects o
      JOIN demo_permissions p ON p.drive_id = o.drive_id AND p.file_id = o.file_id
      WHERE o.file_id = ? AND p.email = ? AND o.trashed = 0
    `).get(fileId, account.email);
    if (!shared) throw httpError(404, 'not_found', 'File was not found on this drive.');
    return rowToRemote(shared);
  }

  async getQuota(account) {
    const row = this.db.prepare(`
      SELECT quota_bytes, used_bytes FROM demo_accounts WHERE drive_id = ?
    `).get(account.id);
    if (!row) throw httpError(404, 'not_found', 'Demo drive was not found.');
    return { limitBytes: row.quota_bytes, usedBytes: row.used_bytes };
  }

  async getThumbnail(account, file) {
    const row = this.#ownedOrShared(account, file.fileId);
    if (!row?.thumbnail_key) throw httpError(404, 'missing_media', 'This file has no thumbnail.');
    const full = resolveAsset(this.assetsDir, row.thumbnail_key);
    const buffer = fs.readFileSync(full);
    return {
      statusCode: 200,
      contentType: contentTypeForKey(row.thumbnail_key),
      contentLength: buffer.length,
      contentRange: null,
      stream: Readable.from([buffer]),
    };
  }

  async openReadStream(account, file, rangeHeader) {
    const row = this.db.prepare(`
      SELECT * FROM demo_objects WHERE drive_id = ? AND file_id = ? AND trashed = 0
    `).get(account.id, file.fileId);
    if (!row) throw httpError(404, 'not_found', 'File was not found on this drive.');
    if (!row.media_key || (!row.mime_type.startsWith('video/') && !row.mime_type.startsWith('image/'))) {
      throw httpError(415, 'not_streamable', 'This file cannot be streamed.');
    }
    const full = resolveAsset(this.assetsDir, row.media_key);
    return openLocalRange(full, rangeHeader, contentTypeForKey(row.media_key));
  }

  async trashFile(account, fileId) {
    const row = this.db.prepare(`
      SELECT * FROM demo_objects WHERE drive_id = ? AND file_id = ?
    `).get(account.id, fileId);
    if (!row) throw httpError(404, 'not_found', 'File was not found on this drive.');
    if (!row.trashed) {
      const tx = this.db.transaction(() => {
        this.db.prepare(`
          UPDATE demo_objects SET trashed = 1 WHERE drive_id = ? AND file_id = ?
        `).run(account.id, fileId);
        this.db.prepare(`
          UPDATE demo_accounts
          SET used_bytes = MAX(0, used_bytes - ?)
          WHERE drive_id = ?
        `).run(row.size_bytes, account.id);
      });
      tx();
    }
    return { trashed: true, fileId };
  }

  async shareFile(account, fileId, email, role = 'reader') {
    const owned = this.db.prepare(`
      SELECT * FROM demo_objects WHERE drive_id = ? AND file_id = ? AND trashed = 0
    `).get(account.id, fileId);
    if (!owned) throw httpError(404, 'not_found', 'Only the owner can share this file.');
    if (role !== 'reader' && role !== 'writer') {
      throw httpError(400, 'invalid_role', 'Unsupported permission role.');
    }
    const permissionId = `perm_${newId()}`;
    this.db.prepare(`
      INSERT INTO demo_permissions (id, drive_id, file_id, email, role)
      VALUES (?, ?, ?, ?, ?)
    `).run(permissionId, account.id, fileId, email, role);
    return { permissionId, role, email };
  }

  async revokePermission(account, fileId, permissionId) {
    const result = this.db.prepare(`
      DELETE FROM demo_permissions WHERE id = ? AND drive_id = ? AND file_id = ?
    `).run(permissionId, account.id, fileId);
    if (result.changes === 0) throw httpError(404, 'not_found', 'Permission was not found.');
    return { revoked: true };
  }

  async copyFile(account, fileId, { name } = {}) {
    const source = this.db.prepare(`
      SELECT * FROM demo_objects WHERE file_id = ? AND trashed = 0
    `).get(fileId);
    if (!source) throw httpError(404, 'not_found', 'Source file was not found.');
    const shared = this.db.prepare(`
      SELECT id FROM demo_permissions
      WHERE drive_id = ? AND file_id = ? AND email = ?
    `).get(source.drive_id, fileId, account.email);
    if (source.drive_id !== account.id && !shared) {
      throw httpError(403, 'forbidden', 'This account cannot copy the file.');
    }
    const newFileId = `copy_${newId()}`;
    const tx = this.db.transaction(() => {
      this.db.prepare(`
        INSERT INTO demo_objects (
          drive_id, file_id, name, mime_type, size_bytes, md5_checksum, thumbnail_key,
          media_key, video_duration_ms, modified_time, parents, trashed
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
      `).run(
        account.id,
        newFileId,
        name || source.name,
        source.mime_type,
        source.size_bytes,
        source.md5_checksum,
        source.thumbnail_key,
        source.media_key,
        source.video_duration_ms,
        new Date().toISOString(),
        source.parents,
      );
      this.db.prepare(`
        UPDATE demo_accounts SET used_bytes = used_bytes + ? WHERE drive_id = ?
      `).run(source.size_bytes, account.id);
    });
    tx();
    const created = this.db.prepare(`
      SELECT * FROM demo_objects WHERE drive_id = ? AND file_id = ?
    `).get(account.id, newFileId);
    return rowToRemote(created);
  }

  #ownedOrShared(account, fileId) {
    const owned = this.db.prepare(`
      SELECT * FROM demo_objects WHERE drive_id = ? AND file_id = ?
    `).get(account.id, fileId);
    if (owned) return owned;
    return this.db.prepare(`
      SELECT o.*
      FROM demo_objects o
      JOIN demo_permissions p ON p.drive_id = o.drive_id AND p.file_id = o.file_id
      WHERE o.file_id = ? AND p.email = ?
    `).get(fileId, account.email);
  }
}
