/**
* 职责：SQLite 持久化与品牌名检查。/ Purpose: SQLite persistence and brand-name checks.
* 依赖 / Dependencies: src/db.js, helpers.js.
* 约束：旧产品名用字符串拼接写出，避免测试文件自身包含它。/ Invariants: the retired product name is built by concatenation so this file does not contain it.
*/
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { getSetting, migrate, openDatabase, setSetting } from '../src/db.js';
import { makeContext, rootDir } from './helpers.js';

// 关闭并重新打开后，设置、文件、演示对象数量和 user_version 都保持不变 / After close and reopen, settings, files, demo object count and user_version persist.
test('sqlite schema, rows, and settings survive a reopen', async () => {
  const ctx = await makeContext();
  const databasePath = ctx.config.databasePath;
  const file = ctx.db.prepare('SELECT id, name, size_bytes FROM files LIMIT 1').get();
  assert.ok(file.id);
  setSetting(ctx.db, 'probe', 'frienddrive');
  assert.equal(Number(ctx.db.pragma('user_version', { simple: true })), 1);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM drives').get().n, 4);
  ctx.db.close();

  const reopened = openDatabase(databasePath);
  migrate(reopened);
  assert.equal(getSetting(reopened, 'probe'), 'frienddrive');
  const again = reopened.prepare('SELECT name, size_bytes FROM files WHERE id = ?').get(file.id);
  assert.equal(again.name, file.name);
  assert.equal(again.size_bytes, file.size_bytes);
  assert.equal(reopened.prepare('SELECT COUNT(*) AS n FROM demo_objects').get().n, 34);
  reopened.close();
});

// 关键文件使用 FriendDrive，且不含旧产品名 / Key files use FriendDrive and do not contain the retired product name.
test('branding uses FriendDrive and does not keep the old product name', () => {
  const files = [
    'package.json',
    'Dockerfile',
    'docker-compose.yml',
    'README.md',
    'LICENSE',
    'public/index.html',
    'public/js/app.js',
    'public/js/i18n.js',
    'src/index.js',
  ];
  for (const relative of files) {
    const text = fs.readFileSync(path.join(rootDir, relative), 'utf8');
    const retiredName = ['Omni', 'Drive'].join('');
    assert.equal(text.includes(retiredName), false, relative);
    assert.equal(/frienddrive|FriendDrive/.test(text), true, relative);
  }
});
