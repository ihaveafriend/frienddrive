/**
* 职责：打开 SQLite、建表（schema）、读写 settings 键值表。
* Purpose: open SQLite, create the schema, and read/write the settings key-value table.
* 依赖 / Dependencies: better-sqlite3 (同步 API / synchronous API), node:fs, node:path.
* 约束：表结构只增不改；迁移用 PRAGMA user_version（当前 = 1）记录版本。
* Invariants: schema changes must be additive; migrations are tracked with PRAGMA user_version (currently 1).
* 注意：files.id 是本地 ID，files.file_id 是提供商的远程 ID，二者不要混用；parents 存 JSON 字符串。
* Note: files.id is the local id, files.file_id is the provider's remote id; do not mix them. parents is a JSON string.
*/
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

/**
* 表说明 / Tables:
* settings        键值设置：initialized, demo_enabled, google_client_id, google_client_secret。/ key-value settings.
* drives          已挂载的网盘账号（含 demo），status 为五种状态之一。/ mounted drive accounts incl. demo.
* files           跨盘索引（同步写入），trashed=1 表示已删除或远端已不存在。/ cross-drive index written by sync.
* demo_accounts   演示盘的“远端”配额。/ demo drives' simulated remote quota.
* demo_objects    演示盘的“远端”文件。/ demo drives' simulated remote files.
* demo_permissions 演示盘的临时共享权限。/ demo temporary share permissions.
* oauth_tokens    每个 Google 盘的访问/刷新令牌。/ per-Google-drive access/refresh tokens.
* oauth_states    OAuth 防 CSRF 的 state（15 分钟有效）。/ OAuth CSRF state values (valid 15 min).
*/
const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS drives (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  account_key TEXT NOT NULL,
  label TEXT NOT NULL,
  email TEXT NOT NULL,
  color TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  expires_at TEXT,
  quota_bytes INTEGER,
  used_bytes INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY,
  drive_id TEXT NOT NULL REFERENCES drives(id) ON DELETE CASCADE,
  file_id TEXT NOT NULL,
  name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  md5_checksum TEXT,
  thumbnail_link TEXT,
  video_duration_ms INTEGER,
  modified_time TEXT,
  parents TEXT NOT NULL DEFAULT '[]',
  trashed INTEGER NOT NULL DEFAULT 0,
  media_kind TEXT NOT NULL,
  UNIQUE (drive_id, file_id)
);

CREATE INDEX IF NOT EXISTS idx_files_md5 ON files(md5_checksum);
CREATE INDEX IF NOT EXISTS idx_files_size ON files(size_bytes DESC);
CREATE INDEX IF NOT EXISTS idx_files_drive ON files(drive_id);
CREATE INDEX IF NOT EXISTS idx_files_modified ON files(modified_time DESC);

CREATE TABLE IF NOT EXISTS demo_accounts (
  drive_id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  label TEXT NOT NULL,
  quota_bytes INTEGER NOT NULL,
  used_bytes INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS demo_objects (
  drive_id TEXT NOT NULL,
  file_id TEXT NOT NULL,
  name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  md5_checksum TEXT,
  thumbnail_key TEXT,
  media_key TEXT,
  video_duration_ms INTEGER,
  modified_time TEXT,
  parents TEXT NOT NULL,
  trashed INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (drive_id, file_id)
);

CREATE INDEX IF NOT EXISTS idx_demo_file ON demo_objects(file_id);

CREATE TABLE IF NOT EXISTS demo_permissions (
  id TEXT PRIMARY KEY,
  drive_id TEXT NOT NULL,
  file_id TEXT NOT NULL,
  email TEXT NOT NULL,
  role TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS oauth_tokens (
  drive_id TEXT PRIMARY KEY REFERENCES drives(id) ON DELETE CASCADE,
  access_token TEXT,
  refresh_token TEXT,
  expiry_ms INTEGER
);

CREATE TABLE IF NOT EXISTS oauth_states (
  state TEXT PRIMARY KEY,
  created_ms INTEGER NOT NULL
);
`;

/**
* 打开数据库并设置 WAL、外键、忙等待 5 秒。/ Open the DB with WAL, foreign keys on, 5s busy timeout.
* @param {string} databasePath 文件路径或 ':memory:'。/ file path or ':memory:'.
* 副作用：必要时创建父目录。/ Side effect: creates the parent directory if needed.
*/
export function openDatabase(databasePath) {
  if (databasePath !== ':memory:') {
    fs.mkdirSync(path.dirname(databasePath), { recursive: true });
  }
  const db = new Database(databasePath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  return db;
}

/** 建表（幂等）并把 user_version 设为 1。/ Create tables idempotently and set user_version to 1. */
export function migrate(db) {
  db.exec(SCHEMA);
  const version = Number(db.pragma('user_version', { simple: true }) || 0);
  if (version < 1) db.pragma('user_version = 1');
}

/** 读取设置；不存在返回 null。/ Read a setting; null if missing. */
export function getSetting(db, key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : null;
}

/** 写入设置（转为字符串，存在则覆盖）。/ Write a setting (stringified, upsert). */
export function setSetting(db, key, value) {
  db.prepare(`
    INSERT INTO settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(key, String(value));
}
