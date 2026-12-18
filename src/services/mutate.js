import { httpError } from '../util.js';
import { isDemoEnabled, mustDrive, mustFile } from './library.js';
import { refreshQuota, syncDrive, toAccount } from './sync.js';

function assertVisible(db, drive) {
  if (drive.provider === 'demo' && !isDemoEnabled(db)) {
    throw httpError(404, 'not_found', 'That drive is hidden while demo mode is off.');
  }
}

export async function trashFiles(ctx, ids) {
  if (!Array.isArray(ids) || ids.length === 0) {
    throw httpError(400, 'empty_selection', 'Choose at least one file.');
  }
  const trashed = [];
  for (const id of ids) {
    const file = mustFile(ctx.db, id);
    const drive = mustDrive(ctx.db, file.drive_id);
    assertVisible(ctx.db, drive);
    const adapter = ctx.registry.get(drive.provider);
    await adapter.trashFile(toAccount(drive), file.file_id);
    ctx.db.prepare('UPDATE files SET trashed = 1 WHERE id = ?').run(id);
    await refreshQuota(ctx, drive);
    trashed.push(id);
  }
  return trashed;
}

/**
 * Move a file from one mounted drive to another without pulling bytes through
 * this server. The source account shares the file with the destination email,
 * the destination copies it with files.copy (or the demo equivalent), the copy
 * is checked against the source size, then the original is trashed and the
 * temporary permission is revoked.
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
