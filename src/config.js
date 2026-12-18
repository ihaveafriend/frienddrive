/**
* 职责：把环境变量和调用方覆盖项合并成一份运行配置。
* Purpose: merge environment variables and caller overrides into one runtime config.
* 依赖 / Dependencies: node:path, node:url only.
* 约束：优先级为 overrides > 环境变量 > 默认值；publicBaseUrl 去掉末尾斜杠，供 OAuth 回调地址使用。
* Invariants: precedence overrides > env > defaults; publicBaseUrl is stripped of a trailing slash for the OAuth redirect URI.
* 注意：数据库固定为 <dataDir>/frienddrive.sqlite；演示素材在 assets/demo，前端静态文件在 public/。
* Note: DB is always <dataDir>/frienddrive.sqlite; demo media lives in assets/demo, static UI in public/.
*/
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const srcDir = path.dirname(fileURLToPath(import.meta.url));

/**
* 生成配置对象（纯函数，不读写磁盘）。/ Build the config object (pure; no disk I/O).
* @param {object} overrides 可选覆盖：rootDir, dataDir, port, host, publicBaseUrl, googleClientId, googleClientSecret, databasePath。
*   Optional overrides (tests pass dataDir and sometimes databasePath).
* @returns {{rootDir,dataDir,port,host,publicBaseUrl,googleClientId,googleClientSecret,databasePath,assetsDir,publicDir}}
*/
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
