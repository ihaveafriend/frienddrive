import path from 'node:path';
import { fileURLToPath } from 'node:url';

const srcDir = path.dirname(fileURLToPath(import.meta.url));

export function resolveConfig(overrides = {}) {
  const rootDir = overrides.rootDir || path.resolve(srcDir, '..');
  const dataDir = overrides.dataDir || process.env.DATA_DIR || path.join(rootDir, 'data');
  const publicBaseUrl = String(overrides.publicBaseUrl ?? process.env.PUBLIC_BASE_URL ?? '').replace(/\/$/, '');
  return {
    rootDir,
    dataDir,
    port: Number(overrides.port || process.env.PORT || 8787),
    host: overrides.host || process.env.HOST || '0.0.0.0',
    publicBaseUrl,
    googleClientId: overrides.googleClientId ?? process.env.GOOGLE_CLIENT_ID ?? '',
    googleClientSecret: overrides.googleClientSecret ?? process.env.GOOGLE_CLIENT_SECRET ?? '',
    databasePath: overrides.databasePath || path.join(dataDir, 'frienddrive.sqlite'),
    assetsDir: path.join(rootDir, 'assets', 'demo'),
    publicDir: path.join(rootDir, 'public'),
  };
}
