/**
* 职责：通用小工具：ID、时间、错误对象、状态/日期校验、媒体类型、密钥打码、演示素材路径安全、本地文件 Range 读取。
* Purpose: shared helpers: ids, time, error objects, status/date validation, media kinds, secret masking, safe demo asset paths, local Range reads.
* 依赖 / Dependencies: node:crypto, node:fs, node:path.
* 约束：DRIVE_STATUSES 必须与前端 app.js 的 STATUSES、i18n 的 status.* 和 CSS 的 .badge.<status> 保持一致。
* Invariants: DRIVE_STATUSES must stay in sync with STATUSES in public/js/app.js, status.* in i18n, and .badge.<status> in CSS.
* 注意：httpError 返回的 Error 带 status/code，由 http/app.js 的错误处理中间件转成 JSON。
* Note: errors from httpError carry status/code and are turned into JSON by the error middleware in http/app.js.
*/
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** 网盘状态枚举（顺序即界面展示顺序）/ Drive status enum (order = UI order). */
export const DRIVE_STATUSES = ['active', 'expiring', 'pro_ended', 'free_ended', 'evacuate'];

/** 新连接 Google 账号时轮流使用的颜色 / Colors cycled for newly connected Google accounts. */
export const GOOGLE_COLORS = ['#0A84FF', '#30D158', '#FF9F0A', '#BF5AF2', '#FF375F', '#64D2FF', '#FFD60A'];

/** 当前时间 ISO 字符串 / Current time as ISO string. */
export function nowIso() {
  return new Date().toISOString();
}

/** 18 位十六进制随机 ID / Random 18-hex-char id. */
export function newId() {
  return crypto.randomBytes(9).toString('hex');
}

/**
* 创建带 HTTP 状态码和机器可读 code 的错误。/ Create an Error carrying an HTTP status and machine-readable code.
* @param {number} status @param {string} code @param {string} message @returns {Error}
*/
export function httpError(status, code, message) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  return error;
}

/** 今天 ± days 的 UTC 日期 YYYY-MM-DD（演示盘到期日用）。/ UTC date YYYY-MM-DD offset by days (demo expiry dates). */
export function dateOffset(days) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** MIME → 'video' | 'photo' | 'other'。写入 files.media_kind，筛选依赖它。/ MIME to media kind stored in files.media_kind. */
export function mediaKind(mimeType = '') {
  if (mimeType.startsWith('video/')) return 'video';
  if (mimeType.startsWith('image/')) return 'photo';
  return 'other';
}

/** 打码密钥，只露前 6 后 4 位，避免把完整 clientId 返回前端。/ Mask a secret (first 6 + last 4) so full ids are not sent to the UI. */
export function maskSecret(value) {
  if (!value) return '';
  if (value.length <= 12) return '••••••••';
  return `${value.slice(0, 6)}…${value.slice(-4)}`;
}

/** 是否为 #RRGGBB 颜色 / Whether value is a #RRGGBB color. */
export function isHexColor(value) {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value);
}

/** 校验状态在枚举内，否则抛 400 invalid_status。/ Validate status; throws 400 invalid_status. */
export function assertStatus(status) {
  if (!DRIVE_STATUSES.includes(status)) {
    throw httpError(400, 'invalid_status', 'Unknown drive status.');
  }
  return status;
}

/** 校验 YYYY-MM-DD；空值返回 null。/ Validate YYYY-MM-DD; empty becomes null. */
export function assertDate(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw httpError(400, 'invalid_date', 'Use a YYYY-MM-DD expiry date.');
  }
  return value;
}

/** 按扩展名推断 Content-Type（演示素材用）。/ Guess Content-Type from extension (demo assets). */
export function contentTypeForKey(key = '') {
  const lower = key.toLowerCase();
  if (lower.endsWith('.mp4')) return 'video/mp4';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  return 'application/octet-stream';
}

/**
* 把素材 key 解析为 assetsDir 内的真实文件；拒绝路径穿越（../）和不存在的文件，统一抛 404。
* Resolve an asset key inside assetsDir; rejects path traversal (../) and missing files with 404.
*/
export function resolveAsset(assetsDir, key) {
  if (!key || !/^[a-zA-Z0-9._-]+$/.test(key)) {
    throw httpError(404, 'missing_media', 'Media is not available.');
  }
  const root = path.resolve(assetsDir);
  const full = path.resolve(assetsDir, key);
  if (full !== root && !full.startsWith(`${root}${path.sep}`)) {
    throw httpError(404, 'missing_media', 'Media is not available.');
  }
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
    throw httpError(404, 'missing_media', 'Media is not available.');
  }
  return full;
}

/**
* 按 HTTP Range 头读取本地文件，返回统一的字节流对象 {statusCode, contentType, contentLength, contentRange, stream}。
* Read a local file honoring the HTTP Range header; returns the common byte-stream object.
* 无 Range → 200 全量；合法 Range（含 bytes=-N 后缀）→ 206 部分内容；非法或越界 → 416 且 stream 为 null。
* No Range -> 200 full; valid Range (incl. suffix bytes=-N) -> 206 partial; invalid/unsatisfiable -> 416 with stream null.
* 原因：浏览器 <video> 拖动进度依赖 206；改动会影响 demo-api 测试。/ Why: <video> seeking needs 206; changes affect the demo-api test.
*/
export function openLocalRange(filePath, rangeHeader, contentType) {
  const size = fs.statSync(filePath).size;
  if (!rangeHeader) {
    return {
      statusCode: 200,
      contentType,
      contentLength: size,
      contentRange: null,
      stream: fs.createReadStream(filePath),
    };
  }

  const match = /^bytes=(\d*)-(\d*)$/.exec(String(rangeHeader).trim());
  if (!match) {
    return emptyRange(size, contentType);
  }

  let start;
  let end;
  if (match[1] === '') {
    const suffix = Number(match[2]);
    if (!Number.isFinite(suffix)) return emptyRange(size, contentType);
    start = Math.max(size - suffix, 0);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === '' ? size - 1 : Number(match[2]);
  }

  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= size || start > end) {
    return emptyRange(size, contentType);
  }
  end = Math.min(end, size - 1);
  return {
    statusCode: 206,
    contentType,
    contentLength: end - start + 1,
    contentRange: `bytes ${start}-${end}/${size}`,
    stream: fs.createReadStream(filePath, { start, end }),
  };
}

/** 416 响应对象 / 416 response object. */
function emptyRange(size, contentType) {
  return {
    statusCode: 416,
    contentType,
    contentLength: 0,
    contentRange: `bytes */${size}`,
    stream: null,
  };
}
