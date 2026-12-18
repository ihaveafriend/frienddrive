/**
* 职责：适配器注册表，按 drives.provider 找到对应的 StorageAdapter。
* Purpose: adapter registry; maps drives.provider to the matching StorageAdapter.
* 依赖 / Dependencies: adapters/interface.js, demo/adapter.js, google/adapter.js, db.js.
* 约束：drives.provider 必须等于适配器的 id（当前为 'demo' 和 'googleDrive'）。
* Invariants: drives.provider must equal the adapter id (currently 'demo' and 'googleDrive').
* 注意：Google 适配器通过 tokenStore / oauthConfig / accountDirectory 三个小接口访问 SQLite，不直接依赖 db。
* Note: the Google adapter reaches SQLite only through tokenStore / oauthConfig / accountDirectory, never the db directly.
*/
import { assertAdapter } from './adapters/interface.js';
import { DemoAdapter } from './demo/adapter.js';
import { getSetting } from './db.js';
import { GoogleDriveAdapter } from './google/adapter.js';

/**
* 创建注册表并注册内置适配器（demo、googleDrive）。/ Create the registry and register built-in adapters (demo, googleDrive).
* @param {object} ctx 应用上下文 / application context.
* @returns {{register(adapter), list(): object[], get(id): object}} get 找不到时抛 400 unknown_adapter / get throws 400 unknown_adapter.
*/
export function createRegistry(ctx) {
  const map = new Map();

  /** 校验后注册；同 id 会覆盖。/ Validate then register; same id overwrites. */
  function register(adapter) {
    assertAdapter(adapter);
    map.set(adapter.id, adapter);
    return adapter;
  }

  register(new DemoAdapter({ db: ctx.db, assetsDir: ctx.config.assetsDir }));
  register(new GoogleDriveAdapter({
    fetchImpl: ctx.fetchImpl,
    now: ctx.now,
    tokenStore: {
      /** 读取某盘的 OAuth 令牌，返回 {accessToken, refreshToken, expiryMs} 或 null。/ Read a drive's OAuth tokens or null. */
      get(driveId) {
        const row = ctx.db.prepare(`
          SELECT access_token, refresh_token, expiry_ms FROM oauth_tokens WHERE drive_id = ?
        `).get(driveId);
        if (!row) return null;
        return {
          accessToken: row.access_token,
          refreshToken: row.refresh_token,
          expiryMs: row.expiry_ms,
        };
      },
      /** 保存（新增或覆盖）某盘的 OAuth 令牌。/ Insert or replace a drive's OAuth tokens. */
      save(driveId, token) {
        ctx.db.prepare(`
          INSERT INTO oauth_tokens (drive_id, access_token, refresh_token, expiry_ms)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(drive_id) DO UPDATE SET
            access_token = excluded.access_token,
            refresh_token = excluded.refresh_token,
            expiry_ms = excluded.expiry_ms
        `).run(driveId, token.accessToken, token.refreshToken, token.expiryMs);
      },
    },
    oauthConfig: {
      /** 读取 OAuth 客户端：SQLite settings 优先，其次环境变量。/ Read OAuth client: SQLite settings first, then env. */
      get() {
        return {
          clientId: getSetting(ctx.db, 'google_client_id') || ctx.config.googleClientId || '',
          clientSecret: getSetting(ctx.db, 'google_client_secret') || ctx.config.googleClientSecret || '',
        };
      },
    },
    accountDirectory: {
      /** 列出已连接的 Google 账号 {id, email, label}。/ List connected Google accounts {id, email, label}. */
      list() {
        return ctx.db.prepare(`
          SELECT id, email, label FROM drives WHERE provider = 'googleDrive' ORDER BY created_at, id
        `).all();
      },
    },
  }));

  return {
    register,
    list() {
      return [...map.values()];
    },
    get(id) {
      const adapter = map.get(id);
      if (!adapter) {
        const error = new Error(`No storage adapter is registered for ${id}.`);
        error.status = 400;
        error.code = 'unknown_adapter';
        throw error;
      }
      return adapter;
    },
  };
}
