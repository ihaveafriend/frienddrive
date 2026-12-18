/**
* 职责：写操作：批量移到回收站、跨盘服务器端迁移（单个与批量）。
* Purpose: write operations: batch trash, server-side cross-drive transfer (single and batch).
* 依赖 / Dependencies: library.js, sync.js, ctx.registry.
* 约束：删除一律是“移到回收站”，可恢复；迁移只允许同一 provider 的两个不同网盘。
* Invariants: deletion is always trash (recoverable); transfer only between two different drives of the same provider.
* 注意：迁移任何一步失败都不能丢源文件；详见 transferFile。/ Note: no transfer failure may lose the source; see transferFile.
*/
import { httpError } from '../util.js';
import { isDemoEnabled, mustDrive, mustFile } from './library.js';
import { refreshQuota, syncDrive, toAccount } from './sync.js';

/** 演示模式关闭时，拒绝对演示盘的操作（404）。/ Reject operations on demo drives while demo mode is off (404). */
function assertVisible(db, drive) {
  if (drive.provider === 'demo' && !isDemoEnabled(db)) {
    throw httpError(404, 'not_found', 'That drive is hidden while demo mode is off.');
  }
}

/**
* 批量移到回收站：逐个调用适配器 trashFile，再把索引标记 trashed=1 并刷新配额。
* Trash many files: call adapter trashFile for each, mark the index row trashed=1, refresh quota.
* @param {string[]} ids 本地文件 ID / local file ids. @returns {Promise<string[]>} 已删除的 ID / trashed ids.
*/
const TRASH_CONCURRENCY = 4;
const TRASH_MAX_IDS = 1000;

/**
 * Move many files to the trash (Google Drive trash, or the demo trash).
 * Every id is handled independently: one failure does not stop the rest.
 * Requests are bounded to TRASH_CONCURRENCY in flight, and each affected
 * drive's quota is refreshed once at the end instead of once per file.
 * Returns the trashed ids as an array, with a `failed` property listing failures.
 */
export async function trashFiles(ctx, ids) {
  if (!Array.isArray(ids) || ids.length === 0) {
    throw httpError(400, 'empty_selection', 'Choose at least one file.');
  }
  if (ids.length > TRASH_MAX_IDS) {
    throw httpError(400, 'too_many', 'Select at most ' + TRASH_MAX_IDS + ' files at once.');
  }
  const unique = [...new Set(ids.map((id) => String(id)))];
  const results = new Map();
  const touchedDrives = new Map();
  let cursor = 0;

  async function worker() {
    while (cursor < unique.length) {
      const id = unique[cursor];
      cursor += 1;
      try {
        const file = mustFile(ctx.db, id);
        const drive = mustDrive(ctx.db, file.drive_id);
        assertVisible(ctx.db, drive);
        const adapter = ctx.registry.get(drive.provider);
        await adapter.trashFile(toAccount(drive), file.file_id);
        ctx.db.prepare('UPDATE files SET trashed = 1 WHERE id = ?').run(id);
        touchedDrives.set(drive.id, drive);
        results.set(id, { id, ok: true });
      } catch (error) {
        results.set(id, {
          id,
          ok: false,
          code: error.code || 'trash_failed',
          message: error.message || 'Could not move this file to the trash.',
        });
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(TRASH_CONCURRENCY, unique.length) }, worker));

  for (const drive of touchedDrives.values()) {
    await refreshQuota(ctx, drive).catch(() => {});
  }

  const trashed = [];
  const failed = [];
  for (const id of unique) {
    const result = results.get(id);
    if (result.ok) trashed.push(id);
    else failed.push({ id, code: result.code, message: result.message });
  }
  // Array of trashed ids (backward compatible with dedupe callers), plus a
  // `failed` property listing the ids that could not be trashed.
  trashed.failed = failed;
  return trashed;
}

/**
 * Move a file from one mounted drive to another without pulling bytes through
 * this server. The source account shares the file with the destination email,
 * the destination copies it with files.copy (or the demo equivalent), the copy
 * is checked against the source size, then the original is trashed and the
 * temporary permission is revoked.
 */
/**
* 迁移步骤 / Transfer steps:
* 1. 校验：不同盘、同 provider、源文件远端仍存在。/ Validate: different drives, same provider, source still exists remotely.
* 2. 源账号把文件共享给目标邮箱（reader）。/ Source shares the file with the target email (reader).
* 3. 目标账号服务器端复制。/ Target copies it server-side.
* 4. 读取副本并比对大小；不一致 → 409 size_mismatch。/ Re-read the copy and compare size; mismatch -> 409.
* 5. 源文件移入回收站，然后撤销临时共享。/ Trash the source, then revoke the temporary share.
* 失败回滚：源文件尚未删除时，删除目标上的坏副本；无论如何撤销临时共享。/ Rollback: if source not yet trashed, trash the bad copy; always revoke the share.
* 最后重新同步两个盘，让索引反映结果。/ Finally re-sync both drives so the index reflects the result.
*/
export async function transferFile(ctx, { fileLocalId, targetDriveId }) {
  const sourceFile = mustFile(ctx.db, fileLocalId);
  const sourceDrive = mustDrive(ctx.db, sourceFile.drive_id);
  const targetDrive = mustDrive(ctx.db, targetDriveId);
  assertVisible(ctx.db, sourceDrive);
  assertVisible(ctx.db, targetDrive);
  if (sourceDrive.id === targetDrive.id) {
    throw httpError(400, 'same_drive', 'Choose a different destination drive.');
  }
  if (sourceDrive.provider !== targetDrive.provider) {
    throw httpError(400, 'provider_mismatch', 'Server-side transfer needs both drives on the same provider.');
  }

  const adapter = ctx.registry.get(sourceDrive.provider);
  const sourceAccount = toAccount(sourceDrive);
  const targetAccount = toAccount(targetDrive);
  const remote = await adapter.getFile(sourceAccount, sourceFile.file_id);
  if (!remote || remote.trashed) {
    throw httpError(404, 'missing_source', 'Source file is no longer available.');
  }

  let permission = null;
  let copied = null;
  let sourceTrashed = false;
  try {
    permission = await adapter.shareFile(sourceAccount, remote.fileId, targetDrive.email, 'reader');
    copied = await adapter.copyFile(targetAccount, remote.fileId, { name: remote.name });
    const verified = await adapter.getFile(targetAccount, copied.fileId);
    const sameSize = verified && !verified.trashed && Number(verified.sizeBytes) === Number(remote.sizeBytes);
    if (!sameSize) {
      throw httpError(409, 'size_mismatch', 'Copied file size did not match the source. Original was kept.');
    }
    await adapter.trashFile(sourceAccount, remote.fileId);
    sourceTrashed = true;
    await adapter.revokePermission(sourceAccount, remote.fileId, permission.permissionId);
    permission = null;
  } catch (error) {
    if (!sourceTrashed && copied?.fileId) {
      await adapter.trashFile(targetAccount, copied.fileId).catch(() => {});
    }
    if (permission?.permissionId) {
      await adapter.revokePermission(sourceAccount, remote.fileId, permission.permissionId).catch(() => {});
    }
    throw error;
  }

  await syncDrive(ctx, sourceDrive);
  await syncDrive(ctx, targetDrive);
  return {
    sourceId: sourceFile.id,
    sourceFileId: remote.fileId,
    copiedFileId: copied.fileId,
    sizeBytes: Number(remote.sizeBytes),
    targetDriveId: targetDrive.id,
  };
}

/**
* 批量迁移：逐个执行，单个失败不影响其他，返回每项 {id, ok, ...}。/ Batch transfer: each file independently; returns per-item {id, ok, ...}.
*/
export async function transferFiles(ctx, { ids, targetDriveId }) {
  if (!Array.isArray(ids) || ids.length === 0) {
    throw httpError(400, 'empty_selection', 'Choose at least one file.');
  }
  if (!targetDriveId) throw httpError(400, 'missing_target', 'Choose a destination drive.');
  const results = [];
  for (const id of ids) {
    try {
      results.push({ id, ok: true, ...(await transferFile(ctx, { fileLocalId: id, targetDriveId })) });
    } catch (error) {
      results.push({
        id,
        ok: false,
        code: error.code || 'transfer_failed',
        message: error.message,
      });
    }
  }
  return results;
}
