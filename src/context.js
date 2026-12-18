import fs from 'node:fs';
import { resolveConfig } from './config.js';
import { migrate, openDatabase } from './db.js';
import { ensureSeeded } from './demo/seed.js';
import { createRegistry } from './registry.js';
import { syncDrive } from './services/sync.js';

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
