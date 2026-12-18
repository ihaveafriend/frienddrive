import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const DRIVE_STATUSES = ['active', 'expiring', 'pro_ended', 'free_ended', 'evacuate'];

export const GOOGLE_COLORS = ['#0A84FF', '#30D158', '#FF9F0A', '#BF5AF2', '#FF375F', '#64D2FF', '#FFD60A'];

export function nowIso() {
  return new Date().toISOString();
}

export function newId() {
  return crypto.randomBytes(9).toString('hex');
}

export function httpError(status, code, message) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  return error;
}

export function dateOffset(days) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function mediaKind(mimeType = '') {
  if (mimeType.startsWith('video/')) return 'video';
  if (mimeType.startsWith('image/')) return 'photo';
  return 'other';
}

export function maskSecret(value) {
  if (!value) return '';
  if (value.length <= 12) return '••••••••';
  return `${value.slice(0, 6)}…${value.slice(-4)}`;
}

export function isHexColor(value) {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value);
}

export function assertStatus(status) {
  if (!DRIVE_STATUSES.includes(status)) {
    throw httpError(400, 'invalid_status', 'Unknown drive status.');
  }
  return status;
}

export function assertDate(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw httpError(400, 'invalid_date', 'Use a YYYY-MM-DD expiry date.');
  }
  return value;
}

export function contentTypeForKey(key = '') {
  const lower = key.toLowerCase();
  if (lower.endsWith('.mp4')) return 'video/mp4';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  return 'application/octet-stream';
}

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

function emptyRange(size, contentType) {
  return {
    statusCode: 416,
    contentType,
    contentLength: 0,
    contentRange: `bytes */${size}`,
    stream: null,
  };
}
