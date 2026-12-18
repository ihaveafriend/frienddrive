import { mediaKind, newId, nowIso } from '../util.js';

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

export function toAccount(drive) {
  return {
    id: drive.id,
    email: drive.email,
    label: drive.label,
    provider: drive.provider,
  };
}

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

export async function refreshQuota(ctx, drive) {
  const adapter = ctx.registry.get(drive.provider);
  const quota = await adapter.getQuota(toAccount(drive));
  ctx.db.prepare(`
    UPDATE drives SET quota_bytes = ?, used_bytes = ?, updated_at = ? WHERE id = ?
  `).run(quota.limitBytes ?? null, quota.usedBytes ?? null, nowIso(), drive.id);
  return quota;
}

export async function syncAll(ctx, drives) {
  const results = [];
  for (const drive of drives) {
    results.push({ id: drive.id, ...(await syncDrive(ctx, drive)) });
  }
  return results;
}
