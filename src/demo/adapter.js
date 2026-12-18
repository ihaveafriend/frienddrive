/**
* 职责：演示模式的 StorageAdapter：用 SQLite 表 demo_* 模拟“远端”网盘，素材从 assets/demo 读取。
* Purpose: demo StorageAdapter: SQLite demo_* tables simulate remote drives; media is read from assets/demo.
* 依赖 / Dependencies: util.js (openLocalRange, resolveAsset, contentTypeForKey, newId, httpError).
* 约束：行为要尽量贴近 Google：复制需要拥有或被共享；回收站可恢复；配额随增删变化。
* Invariants: mimic Google: copy requires ownership or a share; trash is recoverable; quota changes on add/remove.
* 注意：demo_objects 是“远端”，files 是“索引”；修改 demo_objects 后由 sync 更新 files。
* Note: demo_objects is the 'remote', files is the 'index'; sync copies demo_objects changes into files.
*/
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { contentTypeForKey, httpError, newId, openLocalRange, resolveAsset } from '../util.js';

/** demo_objects 行 → 统一远程文件对象。/ demo_objects row -> common remote file. */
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

/** 演示适配器，id = 'demo'。/ Demo adapter, id = 'demo'. */
export class DemoAdapter {
  id = 'demo';
  displayName = 'Demo';

  /** @param {{db, assetsDir}} deps */
  constructor({ db, assetsDir }) {
    this.db = db;
    this.assetsDir = assetsDir;
  }

  /** 列出演示账号。/ List demo accounts. */
  async listAccounts() {
    return this.db.prepare(`
      SELECT drive_id AS id, email, label
      FROM demo_accounts
      ORDER BY drive_id
    `).all();
  }

  /** 返回假令牌（契约要求实现）。/ Return fake tokens (required by the contract). */
  async refreshToken(account) {
    return {
      accessToken: `demo-${account.id}`,
      refreshToken: `demo-refresh-${account.id}`,
      expiresIn: 3600,
    };
  }

  /** 列出某演示盘未删除的文件，单页返回。/ List non-trashed files of one demo drive, single page. */
  async listFiles(account) {
    const rows = this.db.prepare(`
      SELECT * FROM demo_objects
      WHERE drive_id = ? AND trashed = 0
      ORDER BY modified_time DESC
    `).all(account.id);
    return { files: rows.map(rowToRemote), nextPageToken: null };
  }

  /**
  * 读取文件：自己拥有的直接返回；否则查找共享给本账号邮箱的文件。/ Get a file: owned first, else one shared to this account's email.
  * 原因：迁移校验副本时，目标账号需要能读取共享来的源文件。/ Why: transfer verification needs the target to read the shared source.
  */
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

  /** 读取演示盘配额。/ Get demo drive quota. */
  async getQuota(account) {
    const row = this.db.prepare(`
      SELECT quota_bytes, used_bytes FROM demo_accounts WHERE drive_id = ?
    `).get(account.id);
    if (!row) throw httpError(404, 'not_found', 'Demo drive was not found.');
    return { limitBytes: row.quota_bytes, usedBytes: row.used_bytes };
  }

  /** 读取缩略图文件（整张读入内存）。/ Read the thumbnail file (fully buffered). */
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

  /** 流式读取图片/视频，支持 Range（206）；其他类型抛 415。/ Stream image/video with Range support (206); other types throw 415. */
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

  /** 标记删除并减少已用空间（幂等，重复删除不重复扣减）。/ Mark trashed and decrease used bytes (idempotent). */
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

  /** 记录一条共享权限，返回 permissionId。/ Record a share permission and return permissionId. */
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

  /** 删除共享权限；不存在抛 404。/ Delete a share permission; 404 if missing. */
  async revokePermission(account, fileId, permissionId) {
    const result = this.db.prepare(`
      DELETE FROM demo_permissions WHERE id = ? AND drive_id = ? AND file_id = ?
    `).run(permissionId, account.id, fileId);
    if (result.changes === 0) throw httpError(404, 'not_found', 'Permission was not found.');
    return { revoked: true };
  }

  /**
  * 以当前账号复制文件到自己盘：源文件须为自己所有或已共享给自己；新 ID 为 copy_<随机>，并增加已用空间。
  * Copy a file into this account: source must be owned or shared; new id is copy_<random>; used bytes increase.
  */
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

  /** 查找自己拥有或共享给自己的文件行。/ Find a row owned by or shared with this account. */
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
