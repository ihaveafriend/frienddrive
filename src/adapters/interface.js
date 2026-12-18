/**
* 职责：定义 StorageAdapter 契约（所有云盘提供商必须实现的方法清单）并校验适配器。
* Purpose: define the StorageAdapter contract (methods every provider must implement) and validate adapters.
* 依赖 / Dependencies: util.js (httpError).
* 约束：新增提供商（OneDrive/Dropbox/R2…）必须实现 ADAPTER_METHODS 全部方法，并通过 tests/adapter-contract.test.js。
* Invariants: a new provider (OneDrive/Dropbox/R2...) must implement every ADAPTER_METHODS entry and pass tests/adapter-contract.test.js.
*/
import { httpError } from '../util.js';

// 以下为原有契约说明（保留不动）/ Original contract description below (kept unchanged).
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
/** 必须实现的方法名 / Method names every adapter must implement. */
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

/**
* 校验适配器是否有 id、displayName 和全部契约方法；不合格抛 500 bad_adapter。
* Validate that an adapter has id, displayName and every contract method; throws 500 bad_adapter otherwise.
* @param {object} adapter @returns {object} 同一个适配器 / the same adapter.
*/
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
