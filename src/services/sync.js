/**
* 职责：同步/索引：把适配器列出的远程文件写入 files 表，并刷新网盘配额。
* Purpose: sync/index: write files listed by an adapter into the files table and refresh drive quota.
* 依赖 / Dependencies: util.js, ctx.registry.
* 约束：按 (drive_id, file_id) upsert，保留原有本地 id；远程已消失的文件标记 trashed=1（不物理删除）。
* Invariants: upsert on (drive_id, file_id) keeping the local id; files gone remotely are marked trashed=1 (never hard-deleted).
* 注意：最多翻 50 页（约 5 万个文件），防止异常分页死循环。/ Note: at most 50 pages (~50k files) to avoid runaway pagination.
*/
import { mediaKind, newId, nowIso } from '../util.js';

/** 按 (drive_id, file_id) 冲突时更新元数据，但不改 id。/ On conflict update metadata but keep id. */
const UPSERT = `
INSERT INTO files (
  id, drive_id, file_id, name, mime_type, size_bytes, md5_checksum, thumbnail_link,
  video_duration_ms, modified_time, parents, trashed, media_kind
) VALUES (
  @id, @drive_id, @file_id, @name, @mime_type, @size_bytes, @md5_checksum, @thumbnail_link,
  @video_duration_ms, @modified_time, @parents, @trashed, @media_kind
)
ON CONFLICT(drive_id, file_id) DO UPDATE SET
  name = excluded.name,
  mime_type = excluded.mime_type,
  size_bytes = excluded.size_bytes,
  md5_checksum = excluded.md5_checksum,
  thumbnail_link = excluded.thumbnail_link,
  video_duration_ms = excluded.video_duration_ms,
  modified_time = excluded.modified_time,
  parents = excluded.parents,
  trashed = excluded.trashed,
  media_kind = excluded.media_kind
`;

/** 网盘行 → 适配器使用的账号对象 {id, email, label, provider}。/ Drive row -> account object used by adapters. */
export function toAccount(drive) {
  return {
    id: drive.id,
    email: drive.email,
    label: drive.label,
    provider: drive.provider,
  };
}

/**
* 同步一个网盘：逐页 upsert → 把未见过的旧文件标记为已删除 → 刷新配额。/ Sync one drive: upsert pages -> mark unseen old rows trashed -> refresh quota.
* @returns {Promise<{indexed: number}>} 本次看到的文件数 / number of files seen.
* 副作用：网络/适配器读取，写 files 和 drives。/ Side effects: adapter/network reads, writes files and drives.
*/
export async function syncDrive(ctx, drive) {
  const adapter = ctx.registry.get(drive.provider);
  const account = toAccount(drive);
  const seen = new Set();
  const upsert = ctx.db.prepare(UPSERT);
  let pageToken = undefined;
  let guard = 0;
  do {
    const page = await adapter.listFiles(account, { pageToken });
    const write = ctx.db.transaction((files) => {
      for (const file of files) {
        seen.add(file.fileId);
        upsert.run({
          id: newId(),
          drive_id: drive.id,
          file_id: file.fileId,
          name: file.name,
          mime_type: file.mimeType || 'application/octet-stream',
          size_bytes: Number(file.sizeBytes) || 0,
          md5_checksum: file.md5Checksum || null,
          thumbnail_link: file.thumbnailLink || null,
          video_duration_ms: file.videoDurationMs == null ? null : Number(file.videoDurationMs),
          modified_time: file.modifiedTime || null,
          parents: JSON.stringify(file.parents || []),
          trashed: file.trashed ? 1 : 0,
          media_kind: mediaKind(file.mimeType),
        });
      }
    });
    write(page.files || []);
    pageToken = page.nextPageToken || null;
    guard += 1;
  } while (pageToken && guard < 50);

  const existing = ctx.db.prepare(`
    SELECT file_id FROM files WHERE drive_id = ? AND trashed = 0
  `).all(drive.id);
  const mark = ctx.db.prepare('UPDATE files SET trashed = 1 WHERE drive_id = ? AND file_id = ?');
  const hideMissing = ctx.db.transaction((rows) => {
    for (const row of rows) {
      if (!seen.has(row.file_id)) mark.run(drive.id, row.file_id);
    }
  });
  hideMissing(existing);
  await refreshQuota(ctx, drive);
  return { indexed: seen.size };
}

/** 从适配器读取配额并写回 drives。/ Read quota from the adapter and store it on drives. */
export async function refreshQuota(ctx, drive) {
  const adapter = ctx.registry.get(drive.provider);
  const quota = await adapter.getQuota(toAccount(drive));
  ctx.db.prepare(`
    UPDATE drives SET quota_bytes = ?, used_bytes = ?, updated_at = ? WHERE id = ?
  `).run(quota.limitBytes ?? null, quota.usedBytes ?? null, nowIso(), drive.id);
  return quota;
}

/** 依次同步多个网盘。/ Sync several drives sequentially. */
export async function syncAll(ctx, drives) {
  const results = [];
  for (const drive of drives) {
    results.push({ id: drive.id, ...(await syncDrive(ctx, drive)) });
  }
  return results;
}
