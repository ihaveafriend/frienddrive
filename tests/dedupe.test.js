/**
* 职责：跨盘 MD5 去重与“保留最佳”规则测试。/ Purpose: tests cross-drive MD5 dedupe and the keep-best rule.
* 依赖 / Dependencies: services/dedupe.js, demo/catalog.js (GB), helpers.js.
*/
import assert from 'node:assert/strict';
import test from 'node:test';
import { GB } from '../src/demo/catalog.js';
import { chooseBest, dedupeSummary, keepGroup } from '../src/services/dedupe.js';
import { makeContext } from './helpers.js';

// 重复组给出可回收空间；推荐保留状态正常且空间更大的 demo-pro-a；保留后该组消失 / Groups report reclaimable bytes; demo-pro-a (healthy, roomy) is recommended; after keeping, the group disappears.
test('cross-drive md5 groups report reclaimable bytes and prefer a healthy roomy drive', async () => {
  const ctx = await makeContext();
  const summary = dedupeSummary(ctx.db);
  assert.ok(summary.groupCount >= 7);
  assert.equal(summary.groups[0].name, 'Iceland 4K.mp4');
  assert.equal(summary.groups[0].count, 2);
  assert.equal(summary.groups[0].reclaimableBytes, Math.round(8.6 * GB));
  assert.equal(summary.groups[0].copies.find((copy) => copy.recommended).driveId, 'demo-pro-a');
  assert.ok(summary.reclaimableBytes > summary.groups[0].reclaimableBytes);

  const harbor = summary.groups.find((group) => group.name === 'Harbor Sunset.jpg');
  assert.equal(harbor.count, 3);
  assert.equal(harbor.copies.filter((copy) => copy.driveStatus === 'free_ended').length, 1);
  assert.equal(chooseBest(harbor.copies).driveId, 'demo-pro-a');

  const kept = await keepGroup(ctx, { md5: summary.groups[0].md5 });
  assert.equal(kept.trashed.length, 1);
  const remaining = dedupeSummary(ctx.db);
  assert.equal(remaining.groups.some((group) => group.md5 === summary.groups[0].md5), false);
  const survivor = ctx.db.prepare(`
    SELECT d.id
    FROM files f JOIN drives d ON d.id = f.drive_id
    WHERE f.name = 'Iceland 4K.mp4' AND f.trashed = 0
  `).all();
  assert.deepEqual(survivor.map((row) => row.id), ['demo-pro-a']);
  ctx.db.close();
});
