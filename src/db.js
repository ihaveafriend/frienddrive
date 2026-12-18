import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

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

export function migrate(db) {
  db.exec(SCHEMA);
  const version = Number(db.pragma('user_version', { simple: true }) || 0);
  if (version < 1) db.pragma('user_version = 1');
}

export function getSetting(db, key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : null;
}

export function setSetting(db, key, value) {
  db.prepare(`
    INSERT INTO settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(key, String(value));
}
