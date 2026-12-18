/**
* 职责：演示模式的静态目录：4 个演示盘、25 个素材定义、34 个“文件放在哪个盘”的摆放记录。
* Purpose: static demo catalog: 4 demo drives, 25 media definitions, 34 placements of files onto drives.
* 依赖 / Dependencies: node:crypto, node:fs, assets/demo/manifest.json（视频时长）。
* 约束：测试依赖这些数据——4 个盘、34 条 demo_objects、状态顺序 active,active,expiring,free_ended、最大文件 Workshop-Archive.zip。
* Invariants: tests rely on this data: 4 drives, 34 demo_objects, status order active,active,expiring,free_ended, largest file Workshop-Archive.zip.
* 注意：同一 key 出现在多个盘 = 相同 MD5 = 重复组（如 iceland 在 pro-a 和 pro-b）。
* Note: the same key on several drives = same MD5 = a duplicate group (e.g. iceland on pro-a and pro-b).
*/
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const GB = 1024 ** 3;
/** 字节单位常量 / Byte unit constants. */
export const MB = 1024 ** 2;

const gb = (value) => Math.round(value * GB);
const mb = (value) => Math.round(value * MB);

/** 由标签生成稳定的假 MD5（同 key 永远相同）。/ Deterministic fake MD5 from a label (same key always matches). */
export function demoMd5(label) {
  return crypto.createHash('md5').update(`frienddrive:${label}`).digest('hex');
}

/** 演示盘定义；expiresOffsetDays 相对今天计算到期日。/ Demo drives; expiresOffsetDays is relative to today. */
export const DEMO_DRIVES = [
  {
    id: 'demo-main',
    label: 'Main',
    email: 'main@frienddrive.app',
    color: '#0A84FF',
    status: 'active',
    quotaBytes: gb(15),
    usedBytes: gb(14.2),
    expiresOffsetDays: null,
  },
  {
    id: 'demo-pro-a',
    label: 'Pro Drive A',
    email: 'pro-a@frienddrive.app',
    color: '#30D158',
    status: 'active',
    quotaBytes: gb(2048),
    usedBytes: gb(420),
    expiresOffsetDays: null,
  },
  {
    id: 'demo-pro-b',
    label: 'Pro Drive B',
    email: 'pro-b@frienddrive.app',
    color: '#FF9F0A',
    status: 'expiring',
    quotaBytes: gb(2048),
    usedBytes: gb(860),
    expiresOffsetDays: 18,
  },
  {
    id: 'demo-legacy',
    label: 'Legacy',
    email: 'legacy@frienddrive.app',
    color: '#FF453A',
    status: 'free_ended',
    quotaBytes: gb(15),
    usedBytes: gb(14.6),
    expiresOffsetDays: -40,
  },
];

/** 构造照片条目 / Build a photo entry. */
function photo(key, name, sizeMb, parents = ['album-photos']) {
  return {
    key,
    name,
    mimeType: 'image/jpeg',
    sizeBytes: mb(sizeMb),
    md5: demoMd5(key),
    thumb: `${key}.jpg`,
    media: `${key}.jpg`,
    parents,
    durationFallback: null,
  };
}

/** 构造视频条目；durationFallback 在 manifest 缺失时使用。/ Build a video entry; durationFallback used if manifest is missing. */
function video(key, name, sizeGb, thumb, media, durationFallback, parents = ['album-videos']) {
  return {
    key,
    name,
    mimeType: 'video/mp4',
    sizeBytes: gb(sizeGb),
    md5: demoMd5(key),
    thumb,
    media,
    parents,
    durationFallback,
  };
}

/** 构造其他文件条目（压缩包、PDF），无可播放媒体。/ Build an 'other' entry (archives, PDFs) with no playable media. */
function other(key, name, mimeType, sizeBytes, thumb, parents = ['album-files']) {
  return {
    key,
    name,
    mimeType,
    sizeBytes,
    md5: demoMd5(key),
    thumb,
    media: null,
    parents,
    durationFallback: null,
  /** 全部素材定义 / All media definitions. */
  };
}

export const DEMO_MEDIA = [
  photo('harbor', 'Harbor Sunset.jpg', 6.8, ['album-travel']),
  photo('cedar', 'Cedar Trail.jpg', 8.1, ['album-travel']),
  photo('rain', 'City Rain.jpg', 5.4),
  photo('bowl', 'Porcelain Bowl.jpg', 4.2),
  photo('snow', 'Snow Field.jpg', 7.6, ['album-travel']),
  photo('neon', 'Neon Alley.jpg', 5.9),
  photo('desert', 'Desert Road.jpg', 9.2, ['album-travel']),
  photo('glass', 'Glass House.jpg', 6.1),
  photo('coffee', 'Morning Coffee.jpg', 3.4),
  photo('ocean', 'Ocean Foam.jpg', 7.1, ['album-travel']),
  photo('gate', 'Red Gate.jpg', 4.8),
  photo('studio', 'Studio Light.jpg', 3.9),
  photo('bicycle', 'Yellow Bicycle.jpg', 5.2),
  photo('library', 'Library Stacks.jpg', 6.4),
  photo('rooftop', 'Rooftop Dusk.jpg', 8.4),
  photo('greenhouse', 'Greenhouse.jpg', 4.6),
  video('iceland', 'Iceland 4K.mp4', 8.6, 'poster-iceland.jpg', 'video-iceland.mp4', 8000),
  video('market', 'Night Market.mp4', 1.4, 'poster-market.jpg', 'video-market.mp4', 12000),
  video('lecture', 'Lecture Notes.mp4', 2.2, 'poster-lecture.jpg', 'video-lecture.mp4', 10000),
  video('studio-walk', 'Studio Walk.mp4', 860 / 1024, 'poster-studio.jpg', 'video-studio.mp4', 6000),
  other('workshop', 'Workshop-Archive.zip', 'application/zip', gb(18.4), 'doc-archive.jpg'),
  other('raw', 'Camera-RAW.zip', 'application/zip', gb(12.2), 'doc-raw.jpg'),
  other('backup', 'Old-Backup.tar', 'application/x-tar', gb(9.8), 'doc-backup.jpg'),
  other('contract', 'Contract-Scan.pdf', 'application/pdf', mb(48), 'doc-contract.jpg'),
  other('invoice', 'Invoice-March.pdf', 'application/pdf', mb(12), 'doc-invoice.jpg'),
];

const byKey = new Map(DEMO_MEDIA.map((item) => [item.key, item]));

/** 按 key 取素材，未知 key 直接抛错（种子数据写错时尽早暴露）。/ Look up media by key; throws on unknown key to catch seed typos early. */
export function mediaByKey(key) {
  const item = byKey.get(key);
  if (!item) throw new Error(`Unknown demo media key: ${key}`);
  return item;
}
/** 摆放记录：哪个素材放在哪个演示盘、修改时间。/ Placements: which media sits on which demo drive, with modified time. */

export const DEMO_PLACEMENTS = [
  { key: 'studio-walk', driveId: 'demo-pro-a', modifiedTime: '2026-12-16T09:40:00.000Z' },
  { key: 'coffee', driveId: 'demo-main', modifiedTime: '2026-12-16T09:12:00.000Z' },
  { key: 'bowl', driveId: 'demo-pro-b', modifiedTime: '2026-12-16T08:05:00.000Z' },
  { key: 'rain', driveId: 'demo-main', modifiedTime: '2026-12-14T18:20:00.000Z' },
  { key: 'neon', driveId: 'demo-pro-b', modifiedTime: '2026-12-14T16:02:00.000Z' },
  { key: 'harbor', driveId: 'demo-main', modifiedTime: '2026-12-14T11:24:00.000Z' },
  { key: 'cedar', driveId: 'demo-pro-a', modifiedTime: '2026-12-10T15:10:00.000Z' },
  { key: 'ocean', driveId: 'demo-pro-a', modifiedTime: '2026-12-10T12:00:00.000Z' },
  { key: 'glass', driveId: 'demo-pro-a', modifiedTime: '2026-12-10T09:30:00.000Z' },
  { key: 'iceland', driveId: 'demo-pro-a', modifiedTime: '2026-12-06T20:12:00.000Z' },
  { key: 'snow', driveId: 'demo-main', modifiedTime: '2026-12-06T08:40:00.000Z' },
  { key: 'bicycle', driveId: 'demo-main', modifiedTime: '2026-12-06T07:15:00.000Z' },
  { key: 'iceland', driveId: 'demo-pro-b', modifiedTime: '2026-12-05T19:00:00.000Z' },
  { key: 'market', driveId: 'demo-main', modifiedTime: '2026-11-20T21:08:00.000Z' },
  { key: 'rooftop', driveId: 'demo-pro-b', modifiedTime: '2026-11-20T18:42:00.000Z' },
  { key: 'library', driveId: 'demo-pro-a', modifiedTime: '2026-11-20T10:18:00.000Z' },
  { key: 'greenhouse', driveId: 'demo-main', modifiedTime: '2026-11-02T09:00:00.000Z' },
  { key: 'studio', driveId: 'demo-pro-b', modifiedTime: '2026-11-02T08:12:00.000Z' },
  { key: 'gate', driveId: 'demo-legacy', modifiedTime: '2026-11-02T07:40:00.000Z' },
  { key: 'ocean', driveId: 'demo-pro-b', modifiedTime: '2026-10-30T12:00:00.000Z' },
  { key: 'snow', driveId: 'demo-pro-a', modifiedTime: '2026-10-18T09:20:00.000Z' },
  { key: 'harbor', driveId: 'demo-pro-a', modifiedTime: '2026-10-02T15:00:00.000Z' },
  { key: 'market', driveId: 'demo-pro-b', modifiedTime: '2026-09-12T20:00:00.000Z' },
  { key: 'desert', driveId: 'demo-legacy', modifiedTime: '2026-07-19T11:11:00.000Z' },
  { key: 'rooftop', driveId: 'demo-legacy', modifiedTime: '2026-07-01T19:30:00.000Z' },
  { key: 'harbor', driveId: 'demo-legacy', modifiedTime: '2026-06-18T08:00:00.000Z' },
  { key: 'market', driveId: 'demo-legacy', modifiedTime: '2026-06-02T22:10:00.000Z' },
  { key: 'lecture', driveId: 'demo-legacy', modifiedTime: '2026-05-21T13:00:00.000Z' },
  { key: 'workshop', driveId: 'demo-pro-a', modifiedTime: '2026-04-02T10:00:00.000Z' },
  { key: 'raw', driveId: 'demo-pro-b', modifiedTime: '2026-03-28T16:40:00.000Z' },
  { key: 'backup', driveId: 'demo-legacy', modifiedTime: '2026-02-14T09:00:00.000Z' },
  { key: 'contract', driveId: 'demo-main', modifiedTime: '2026-02-02T09:30:00.000Z' },
  { key: 'contract', driveId: 'demo-legacy', modifiedTime: '2026-01-20T09:30:00.000Z' },
  { key: 'invoice', driveId: 'demo-main', modifiedTime: '2026-01-08T12:00:00.000Z' },
];

/** 读取 assets/demo/manifest.json 中的视频时长；不存在返回 {}。/ Read video durations from manifest.json; {} if missing. */
export function loadDurations(assetsDir) {
  const manifestPath = path.join(assetsDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) return {};
  return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
}
