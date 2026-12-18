/**
* 职责：首次启动时把演示目录写入 SQLite（demo_accounts、drives、demo_objects）。
* Purpose: on first start, write the demo catalog into SQLite (demo_accounts, drives, demo_objects).
* 依赖 / Dependencies: db.js, util.js, demo/catalog.js.
* 约束：只执行一次（settings.initialized='1'）；之后用户的删除/迁移不会被重置。
* Invariants: runs once (settings.initialized='1'); later user deletes/moves are never reset.
*/
import { getSetting, setSetting } from '../db.js';
import { dateOffset, nowIso } from '../util.js';
import { DEMO_DRIVES, DEMO_PLACEMENTS, loadDurations, mediaByKey } from './catalog.js';

/** 未初始化时写入演示数据并打开演示模式，返回是否写入。/ Seed if uninitialized and enable demo mode; returns whether seeding happened. */
export function ensureSeeded(db, config) {
  if (getSetting(db, 'initialized') === '1') return false;
  seedDemo(db, config);
  setSetting(db, 'initialized', '1');
  setSetting(db, 'demo_enabled', '1');
  return true;
}

/**
* 在一个事务中写入演示盘和文件。演示文件的远程 ID 为 '<key>__<driveId>'。
* Write demo drives and files in one transaction. Demo remote file ids are '<key>__<driveId>'.
*/
export function seedDemo(db, config) {
  const durations = loadDurations(config.assetsDir);
  const now = nowIso();
  const tx = db.transaction(() => {
    const insertAccount = db.prepare(`
      INSERT INTO demo_accounts (drive_id, email, label, quota_bytes, used_bytes)
      VALUES (@id, @email, @label, @quotaBytes, @usedBytes)
    `);
    const insertDrive = db.prepare(`
      INSERT INTO drives (
        id, provider, account_key, label, email, color, status, expires_at,
        quota_bytes, used_bytes, created_at, updated_at
      ) VALUES (
        @id, 'demo', @id, @label, @email, @color, @status, @expiresAt,
        @quotaBytes, @usedBytes, @now, @now
      )
    `);
    for (const drive of DEMO_DRIVES) {
      const expiresAt = drive.expiresOffsetDays == null ? null : dateOffset(drive.expiresOffsetDays);
      insertAccount.run(drive);
      insertDrive.run({ ...drive, expiresAt, now });
    }

    const insertObject = db.prepare(`
      INSERT INTO demo_objects (
        drive_id, file_id, name, mime_type, size_bytes, md5_checksum, thumbnail_key,
        media_key, video_duration_ms, modified_time, parents, trashed
      ) VALUES (
        @driveId, @fileId, @name, @mimeType, @sizeBytes, @md5, @thumb,
        @media, @duration, @modifiedTime, @parents, 0
      )
    `);
    for (const placement of DEMO_PLACEMENTS) {
      const media = mediaByKey(placement.key);
      const duration = media.media && durations[media.media] != null
        ? durations[media.media]
        : media.durationFallback;
      insertObject.run({
        driveId: placement.driveId,
        fileId: `${placement.key}__${placement.driveId}`,
        name: media.name,
        mimeType: media.mimeType,
        sizeBytes: media.sizeBytes,
        md5: media.md5,
        thumb: media.thumb,
        media: media.media,
        duration,
        modifiedTime: placement.modifiedTime,
        parents: JSON.stringify(media.parents),
      });
    }
  });
  tx();
}
