import { getSetting, setSetting } from '../db.js';
import { dateOffset, nowIso } from '../util.js';
import { DEMO_DRIVES, DEMO_PLACEMENTS, loadDurations, mediaByKey } from './catalog.js';

export function ensureSeeded(db, config) {
  if (getSetting(db, 'initialized') === '1') return false;
  seedDemo(db, config);
  setSetting(db, 'initialized', '1');
  setSetting(db, 'demo_enabled', '1');
  return true;
}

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
