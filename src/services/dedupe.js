/**
* 职责：跨盘 MD5 去重：找出完全相同的文件组，推荐保留哪一份，并清理其余副本。
* Purpose: cross-drive MD5 dedupe: find groups of identical files, recommend which copy to keep, trash the rest.
* 依赖 / Dependencies: library.js (presentFile, visibilitySql, isDemoEnabled), mutate.js (trashFiles).
* 约束：只比较非空 md5_checksum 且未删除的文件；没有 md5 的文件（如 Google 文档）不参与。
* Invariants: only non-empty md5_checksum and non-trashed files are compared; files without md5 (e.g. Google Docs) are ignored.
*/
import { httpError } from '../util.js';
import { isDemoEnabled, presentFile, visibilitySql } from './library.js';
import { trashFiles } from './mutate.js';

/** 保留优先级：数值越小越优先保留。/ Keep priority: lower number is preferred. */
const STATUS_RANK = {
  active: 0,
  expiring: 1,
  pro_ended: 2,
  evacuate: 3,
  free_ended: 4,
};

/**
* 选出推荐保留的副本，依次比较：① 网盘状态更健康 ② 剩余空间更大 ③ 文件更大 ④ 本地 id 更小（保证结果稳定）。
* Pick the recommended copy by: (1) healthier drive status, (2) more free space, (3) larger file, (4) smaller local id (stable result).
* 复制数组再排序，不修改入参。/ Sorts a copy, leaving the input unchanged.
*/
export function chooseBest(copies) {
  return copies.slice().sort((a, b) => {
    const rankA = STATUS_RANK[a.driveStatus] ?? 9;
    const rankB = STATUS_RANK[b.driveStatus] ?? 9;
    if (rankA !== rankB) return rankA - rankB;
    const freeA = a.freeBytes ?? 0;
    const freeB = b.freeBytes ?? 0;
    if (freeA !== freeB) return freeB - freeA;
    if (a.sizeBytes !== b.sizeBytes) return b.sizeBytes - a.sizeBytes;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  })[0];
}

/**
* 找出所有重复组：子查询先找出现 >1 次的 md5，再取这些文件并按 md5 分组。
* Find duplicate groups: a subquery finds md5s seen >1 time, then those rows are grouped by md5.
* 每组：推荐副本排第一，reclaimableBytes = 总大小 − 保留副本大小；组按可回收空间倒序。
* Per group: recommended copy first, reclaimableBytes = total - kept size; groups sorted by reclaimable bytes desc.
*/
export function findDuplicates(db) {
  const demoEnabled = isDemoEnabled(db);
  const rows = db.prepare(`
    SELECT
      f.id, f.drive_id, f.file_id, f.name, f.mime_type, f.size_bytes, f.md5_checksum,
      f.thumbnail_link, f.video_duration_ms, f.modified_time, f.parents, f.trashed, f.media_kind,
      d.label AS drive_label, d.color AS drive_color, d.status AS drive_status,
      d.provider AS drive_provider, d.email AS drive_email, d.quota_bytes, d.used_bytes
    FROM files f
    JOIN drives d ON d.id = f.drive_id
    WHERE f.trashed = 0
      AND f.md5_checksum IS NOT NULL
      AND f.md5_checksum != ''
      AND ${visibilitySql(demoEnabled)}
      AND f.md5_checksum IN (
        SELECT f2.md5_checksum
        FROM files f2
        JOIN drives d2 ON d2.id = f2.drive_id
        WHERE f2.trashed = 0
          AND f2.md5_checksum IS NOT NULL
          AND f2.md5_checksum != ''
          AND ${visibilitySql(demoEnabled).replaceAll('d.', 'd2.')}
        GROUP BY f2.md5_checksum
        HAVING COUNT(*) > 1
      )
    ORDER BY f.size_bytes DESC, f.name ASC
  `).all();

  const groups = new Map();
  for (const row of rows) {
    const copy = presentFile(row);
    if (!groups.has(copy.md5Checksum)) groups.set(copy.md5Checksum, []);
    groups.get(copy.md5Checksum).push(copy);
  }

  const result = [];
  for (const [md5, copies] of groups) {
    const recommended = chooseBest(copies);
    const totalBytes = copies.reduce((sum, copy) => sum + copy.sizeBytes, 0);
    const ordered = [recommended, ...copies.filter((copy) => copy.id !== recommended.id)];
    result.push({
      md5,
      name: recommended.name,
      mediaKind: recommended.mediaKind,
      count: copies.length,
      totalBytes,
      reclaimableBytes: totalBytes - recommended.sizeBytes,
      thumbUrl: recommended.thumbUrl,
      recommendedId: recommended.id,
      copies: ordered.map((copy) => ({ ...copy, recommended: copy.id === recommended.id })),
    });
  }
  result.sort((a, b) => b.reclaimableBytes - a.reclaimableBytes || b.totalBytes - a.totalBytes);
  return result;
}

/** 去重汇总：组数、总可回收字节、分组列表。/ Dedupe summary: group count, total reclaimable bytes, groups. */
export function dedupeSummary(db) {
  const groups = findDuplicates(db);
  return {
    groupCount: groups.length,
    reclaimableBytes: groups.reduce((sum, group) => sum + group.reclaimableBytes, 0),
    groups,
  };
}

/**
* 保留一组中的一份（keepId 指定，否则用推荐），其余移入回收站。/ Keep one copy in a group (keepId or recommended) and trash the others.
* 组不存在 → 404；keepId 不属于该组 → 400。/ Unknown group -> 404; keepId not in group -> 400.
*/
export async function keepGroup(ctx, { md5, keepId }) {
  const group = findDuplicates(ctx.db).find((item) => item.md5 === md5);
  if (!group) throw httpError(404, 'not_found', 'Duplicate group was not found.');
  const keep = keepId ? group.copies.find((copy) => copy.id === keepId) : group.copies.find((copy) => copy.recommended);
  if (!keep) throw httpError(400, 'invalid_keep', 'Choose a copy that belongs to this group.');
  const trashIds = group.copies.filter((copy) => copy.id !== keep.id).map((copy) => copy.id);
  const trashed = await trashFiles(ctx, trashIds);
  return { keptId: keep.id, md5, trashed };
}

/** 对所有重复组保留推荐副本。/ Keep the recommended copy in every duplicate group. */
export async function keepAllBest(ctx) {
  const groups = findDuplicates(ctx.db);
  const results = [];
  for (const group of groups) {
    results.push(await keepGroup(ctx, { md5: group.md5 }));
  }
  return results;
}
