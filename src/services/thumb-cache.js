/**
* 职责：Google Drive 缩略图的服务器端缓存。Google 的 thumbnailLink 只是几小时有效的临时链接，不能当长期地址用。
* Purpose: server-side cache for Google Drive thumbnails. Google's thumbnailLink is a short-lived link (hours), never a durable address.
* 存储：<dataDir>/thumb-cache/<本地文件 id>.<jpg|png|webp|gif>，版本（modified_time|md5）写在同名 .json 里。
* Storage: <dataDir>/thumb-cache/<local file id>.<jpg|png|webp|gif>, with the version (modified_time|md5) in a sibling .json.
* 约束：只有文件内容版本一致时才命中；占位图不缓存；缓存读写失败不影响返回图片。
* Invariants: a hit requires the same content version; placeholders are never cached; cache I/O errors never break the response.
*/
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';

const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };

/** 按文件头识别图片类型；不是图片返回 null。/ Detect image type from magic bytes; null if not an image. */
export function sniffImageType(buffer) {
  if (!buffer || buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return 'image/png';
  if (buffer.toString('latin1', 0, 4) === 'RIFF' && buffer.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (buffer.toString('latin1', 0, 4) === 'GIF8') return 'image/gif';
  return null;
}

/** 文件内容版本：修改时间 + MD5，任一变化都视为内容变了。/ Content version: modified time + MD5; either change counts as a change. */
export function thumbVersion(file) {
  return String(file.modified_time || '') + '|' + String(file.md5_checksum || '');
}

function safeName(id) {
  return String(id).replace(/[^A-Za-z0-9_-]/g, '_');
}

async function readAll(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}

function result(buffer, contentType) {
  return {
    statusCode: 200,
    contentType,
    contentLength: buffer.length,
    contentRange: null,
    stream: Readable.from([buffer]),
  };
}

/**
* 取缩略图：缓存命中直接返回；否则调用 fetchFresh（按文件 id 向 Google 要新缩略图），是真实图片就写入缓存。
* Get a thumbnail: return the cached image on a hit; otherwise call fetchFresh (fresh thumbnail from Google by file id) and cache it if it is a real image.
* @param {{dataDir: string, file: object, fetchFresh: () => Promise<object>}} args file 是 files 表的一行 / file is a files row.
* @returns {Promise<object|null>} 与适配器相同的流结果；取图抛错时返回 null / adapter-style stream result, or null if fetching threw.
*/
export async function getCachedThumbnail({ dataDir, file, fetchFresh }) {
  const dir = path.join(dataDir, 'thumb-cache');
  const base = path.join(dir, safeName(file.id));
  const version = thumbVersion(file);
  try {
    const meta = JSON.parse(fs.readFileSync(base + '.json', 'utf8'));
    const ext = EXT[meta.contentType];
    if (meta.version === version && ext) {
      const buffer = fs.readFileSync(base + '.' + ext);
      if (buffer.length > 0) return result(buffer, meta.contentType);
    }
  } catch {
    // 没有缓存或缓存损坏：重新获取 / no cache or corrupt cache: fetch again.
  }

  let fresh;
  let buffer;
  try {
    fresh = await fetchFresh();
    buffer = await readAll(fresh.stream);
  } catch {
    return null;
  }
  const type = sniffImageType(buffer);
  if (type) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      const tmp = base + '.' + process.pid + '.' + Date.now() + '.tmp';
      fs.writeFileSync(tmp, buffer);
      // 先删旧格式文件，避免内容类型变化后留下旧图 / drop older files in other formats first.
      for (const old of Object.values(EXT)) fs.rmSync(base + '.' + old, { force: true });
      fs.renameSync(tmp, base + '.' + EXT[type]);
      fs.writeFileSync(base + '.json', JSON.stringify({ version, contentType: type }));
    } catch {
      // 写缓存失败也照常返回图片 / still return the image if the cache cannot be written.
    }
    return result(buffer, type);
  }
  // 占位图或非图片：原样返回，不写缓存 / placeholder or non-image: return as is, never cache it.
  return result(buffer, fresh.contentType || 'application/octet-stream');
}
