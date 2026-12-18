/**
* 职责：组装应用上下文 ctx = { db, config, fetchImpl, now, registry }，服务器和测试都从这里启动。
* Purpose: build the application context ctx = { db, config, fetchImpl, now, registry }; both the server and tests start here.
* 依赖 / Dependencies: config.js, db.js, demo/seed.js, registry.js, services/sync.js.
* 约束：fetchImpl 和 now 可注入，测试用 mock Google 替换网络。
* Invariants: fetchImpl and now are injectable so tests can replace the network with the mock Google API.
* 注意：演示数据只在首次运行（settings.initialized 不存在）时写入并索引；skipSeed 可跳过。
* Note: demo data is seeded and indexed only on first run (no settings.initialized); skipSeed disables it.
*/
import fs from 'node:fs';
import { resolveConfig } from './config.js';
import { migrate, openDatabase } from './db.js';
import { ensureSeeded } from './demo/seed.js';
import { createRegistry } from './registry.js';
import { syncDrive } from './services/sync.js';

/**
* 创建上下文：建数据目录 → 打开并迁移 SQLite → 注册适配器 → 首次运行时写入演示数据并索引。
* Create the context: make data dir -> open + migrate SQLite -> register adapters -> seed + index demo data on first run.
* @param {object} overrides 传给 resolveConfig 的覆盖项，另可带 fetchImpl, now, skipSeed。
*   Config overrides plus optional fetchImpl, now, skipSeed.
* @returns {Promise<{db, config, fetchImpl, now, registry}>}
* 副作用：创建目录、写 SQLite（建表、演示数据、索引）。/ Side effects: creates dirs and writes SQLite (schema, demo rows, index).
*/
export async function createContext(overrides = {}) {
  const config = resolveConfig(overrides);
  fs.mkdirSync(config.dataDir, { recursive: true });
  const db = openDatabase(config.databasePath);
  migrate(db);
  const ctx = {
    db,
    config,
    fetchImpl: overrides.fetchImpl || globalThis.fetch.bind(globalThis),
    now: overrides.now || Date.now,
    registry: null,
  };
  ctx.registry = createRegistry(ctx);
  if (!overrides.skipSeed && ensureSeeded(db, config)) {
    const drives = db.prepare(`SELECT * FROM drives WHERE provider = 'demo'`).all();
    for (const drive of drives) await syncDrive(ctx, drive);
  }
  return ctx;
}
