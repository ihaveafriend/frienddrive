import { assertAdapter } from './adapters/interface.js';
import { DemoAdapter } from './demo/adapter.js';
import { getSetting } from './db.js';
import { GoogleDriveAdapter } from './google/adapter.js';

export function createRegistry(ctx) {
  const map = new Map();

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
      get() {
        return {
          clientId: getSetting(ctx.db, 'google_client_id') || ctx.config.googleClientId || '',
          clientSecret: getSetting(ctx.db, 'google_client_secret') || ctx.config.googleClientSecret || '',
        };
      },
    },
    accountDirectory: {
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
