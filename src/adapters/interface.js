import { httpError } from '../util.js';

/**
 * StorageAdapter is the only contract the rest of FriendDrive knows about.
 * UI, dedupe, large-file ranking, and server-side transfer all call these
 * methods. A new provider (OneDrive, Dropbox, Cloudflare R2, WebDAV, rclone)
 * is a class with the same shape registered in the adapter registry.
 *
 * Remote file objects use this shape:
 * {
 *   fileId, name, mimeType, sizeBytes, md5Checksum, thumbnailLink,
 *   videoDurationMs, modifiedTime, parents: string[], trashed?: boolean
 * }
 *
 * Accounts use { id, email, label }.
 * Quotas use { limitBytes, usedBytes }.
 * Byte streams use { statusCode, contentType, contentLength, contentRange, stream }.
 */
export const ADAPTER_METHODS = [
  'listAccounts',
  'refreshToken',
  'listFiles',
  'getFile',
  'getQuota',
  'getThumbnail',
  'openReadStream',
  'trashFile',
  'shareFile',
  'revokePermission',
  'copyFile',
];

export function assertAdapter(adapter) {
  if (!adapter || typeof adapter.id !== 'string' || !adapter.id.trim()) {
    throw httpError(500, 'bad_adapter', 'Storage adapter is missing an id.');
  }
  if (typeof adapter.displayName !== 'string' || !adapter.displayName.trim()) {
    throw httpError(500, 'bad_adapter', `Storage adapter ${adapter.id} is missing a display name.`);
  }
  const missing = ADAPTER_METHODS.filter((name) => typeof adapter[name] !== 'function');
  if (missing.length) {
    throw httpError(500, 'bad_adapter', `Storage adapter ${adapter.id} is missing: ${missing.join(', ')}.`);
  }
  return adapter;
}
