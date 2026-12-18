/**
* 职责：大文件排行测试。/ Purpose: large-file leaderboard tests.
* 依赖 / Dependencies: services/library.js, helpers.js.
*/
import assert from 'node:assert/strict';
import test from 'node:test';
import { listLargeFiles } from '../src/services/library.js';
import { makeContext } from './helpers.js';

// 跨盘合并并按大小倒序；kind 与 driveId 筛选正确 / Merges drives and sorts by size desc; kind and driveId filters work.
test('global large-file leaderboard merges drives and sorts by size', async () => {
  const ctx = await makeContext();
  const files = listLargeFiles(ctx.db);
  assert.equal(files[0].name, 'Workshop-Archive.zip');
  assert.equal(files[0].driveLabel, 'Pro Drive A');
  assert.ok(files.length > 10);
  for (let index = 1; index < files.length; index += 1) {
    assert.ok(files[index - 1].sizeBytes >= files[index].sizeBytes);
  }

  const videos = listLargeFiles(ctx.db, { kind: 'video' });
  assert.ok(videos.every((file) => file.mediaKind === 'video'));
  assert.equal(videos[0].name, 'Iceland 4K.mp4');

  const photos = listLargeFiles(ctx.db, { kind: 'photo' });
  assert.ok(photos.every((file) => file.mediaKind === 'photo'));
  assert.ok(photos[0].sizeBytes >= photos.at(-1).sizeBytes);

  const legacy = listLargeFiles(ctx.db, { driveId: 'demo-legacy' });
  assert.ok(legacy.length >= 1);
  assert.ok(legacy.every((file) => file.driveId === 'demo-legacy'));
  assert.equal(legacy[0].name, 'Old-Backup.tar');
  ctx.db.close();
});
