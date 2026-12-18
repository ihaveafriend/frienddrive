/**
* 职责：演示模式下的端到端 HTTP 冒烟测试，覆盖主要 API。/ Purpose: end-to-end HTTP smoke test in demo mode covering the main APIs.
* 依赖 / Dependencies: helpers.js, assets/demo 媒体文件 / demo media files.
* 约束：依赖演示目录的固定数据（4 个盘、最大文件、重复组）。/ Invariants: depends on fixed demo catalog data (4 drives, largest file, duplicate groups).
*/
import assert from 'node:assert/strict';
import test from 'node:test';
import { api, startApp } from './helpers.js';

// 依次检查：健康检查、首页、bootstrap、相册、大文件筛选、去重、缩略图 JPEG、Range 206、演示迁移、状态修改、迁出、演示开关隐藏与恢复
// Checks in order: health, home page, bootstrap, library, large-file filters, dedupe, JPEG thumbnail, Range 206, demo transfer, status edit, evacuate, demo toggle hide and restore.
test('demo mode serves library, leaderboard, dedupe, transfer, status, and ranged media', async () => {
  const app = await startApp();
  try {
    const health = await api(app.base, '/api/health');
    assert.equal(health.response.status, 200);
    assert.equal(health.data.name, 'FriendDrive');

    const home = await fetch(`${app.base}/`);
    const html = await home.text();
    assert.equal(home.status, 200);
    assert.match(html, /FriendDrive/);
    assert.equal(html.includes(['Omni', 'Drive'].join('')), false);

    const boot = await api(app.base, '/api/bootstrap');
    assert.equal(boot.data.demoEnabled, true);
    assert.equal(boot.data.drives.length, 4);
    assert.equal(boot.data.drives.map((drive) => drive.status).join(','), 'active,active,expiring,free_ended');
    assert.ok(boot.data.libraryCount >= 28);
    assert.ok(boot.data.duplicateGroups >= 7);

    const library = await api(app.base, '/api/library');
    assert.ok(library.data.files.every((file) => file.mediaKind === 'photo' || file.mediaKind === 'video'));
    const video = library.data.files.find((file) => file.mediaKind === 'video');
    assert.ok(video.videoDurationMs > 0);
    assert.match(video.thumbUrl, /^\/api\/media\//);

    const large = await api(app.base, '/api/large-files');
    assert.equal(large.data.files[0].name, 'Workshop-Archive.zip');
    const onlyVideo = await api(app.base, '/api/large-files?kind=video&driveId=demo-pro-a');
    assert.ok(onlyVideo.data.files.every((file) => file.driveId === 'demo-pro-a' && file.mediaKind === 'video'));

    const dedupe = await api(app.base, '/api/dedupe');
    assert.equal(dedupe.data.groups[0].name, 'Iceland 4K.mp4');
    assert.ok(dedupe.data.reclaimableBytes > dedupe.data.groups[0].reclaimableBytes);

    const thumb = await fetch(`${app.base}${video.thumbUrl}`);
    const thumbBytes = Buffer.from(await thumb.arrayBuffer());
    assert.equal(thumb.status, 200);
    assert.match(thumb.headers.get('content-type'), /^image\//);
    assert.equal(thumbBytes[0], 0xff);
    assert.equal(thumbBytes[1], 0xd8);

    const ranged = await fetch(`${app.base}${video.streamUrl}`, { headers: { Range: 'bytes=0-99' } });
    const rangedBytes = Buffer.from(await ranged.arrayBuffer());
    assert.equal(ranged.status, 206);
    assert.match(ranged.headers.get('content-range'), /^bytes 0-99\//);
    assert.equal(ranged.headers.get('accept-ranges'), 'bytes');
    assert.equal(rangedBytes.length, 100);

    const invoice = large.data.files.find((file) => file.name === 'Invoice-March.pdf');
    const moved = await api(app.base, '/api/transfer', {
      method: 'POST',
      body: JSON.stringify({ ids: [invoice.id], targetDriveId: 'demo-pro-b' }),
    });
    assert.equal(moved.response.status, 200);
    assert.equal(moved.data.results[0].ok, true);
    const afterMove = await api(app.base, '/api/large-files?driveId=demo-pro-b');
    const copy = afterMove.data.files.find((file) => file.name === 'Invoice-March.pdf');
    assert.ok(copy);
    assert.equal(copy.sizeBytes, invoice.sizeBytes);
    assert.equal(copy.md5Checksum, invoice.md5Checksum);
    const sourceGone = await api(app.base, '/api/large-files?driveId=demo-main');
    assert.equal(sourceGone.data.files.some((file) => file.id === invoice.id), false);

    const patched = await api(app.base, '/api/drives/demo-legacy', {
      method: 'PATCH',
      body: JSON.stringify({ status: 'free_ended', expiresAt: '2026-11-01' }),
    });
    assert.equal(patched.data.drive.status, 'free_ended');
    assert.equal(patched.data.drive.expiresAt, '2026-11-01');

    const evacuated = await api(app.base, '/api/drives/demo-main/evacuate', { method: 'POST', body: '{}' });
    assert.equal(evacuated.data.drive.status, 'evacuate');

    const hidden = await api(app.base, '/api/demo', {
      method: 'POST',
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(hidden.data.demoEnabled, false);
    assert.equal(hidden.data.drives.length, 0);
    const emptyLibrary = await api(app.base, '/api/library');
    assert.deepEqual(emptyLibrary.data.files, []);

    const restored = await api(app.base, '/api/demo', {
      method: 'POST',
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(restored.data.demoEnabled, true);
    assert.equal(restored.data.drives.length, 4);
  } finally {
    await app.close();
  }
});
