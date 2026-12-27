import fs from 'fs';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';

export const DB_DIR = path.resolve(process.cwd(), 'workspace', '.db');
export const DB_PATH = path.join(DB_DIR, 'comments.sqlite3');
export const BACKUPS_DIR = path.join(DB_DIR, 'backups');

let sharedDb: DatabaseSync | null = null;

export function getSqliteDb(): DatabaseSync {
  if (sharedDb) return sharedDb;

  fs.mkdirSync(DB_DIR, { recursive: true, mode: 0o700 });
  fs.mkdirSync(BACKUPS_DIR, { recursive: true, mode: 0o700 });

  const db = new DatabaseSync(DB_PATH, {
    enableForeignKeyConstraints: true,
    timeout: 5000,
  });

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS auth_accounts (
      email TEXT PRIMARY KEY,
      role TEXT NOT NULL DEFAULT 'member',
      password_salt TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      password_issued_at TEXT NOT NULL,
      password_expires_at TEXT,
      password_version INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      first_login_at TEXT,
      last_login_at TEXT,
      login_count INTEGER NOT NULL DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_auth_accounts_role ON auth_accounts(role);

    CREATE TABLE IF NOT EXISTS auth_sessions (
      session_id TEXT PRIMARY KEY,
      nonce_hash TEXT NOT NULL UNIQUE,
      email TEXT NOT NULL,
      role TEXT NOT NULL,
      password_version INTEGER NOT NULL,
      issued_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      password_expires_at TEXT,
      revoked_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_auth_sessions_email ON auth_sessions(email, issued_at DESC);
    CREATE INDEX IF NOT EXISTS idx_auth_sessions_nonce ON auth_sessions(nonce_hash);

    CREATE TABLE IF NOT EXISTS comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      page_path TEXT NOT NULL,
      selected_text TEXT NOT NULL,
      context_prefix TEXT NOT NULL DEFAULT '',
      context_suffix TEXT NOT NULL DEFAULT '',
      occurrence_index INTEGER NOT NULL DEFAULT 0,
      body TEXT NOT NULL,
      author_email TEXT NOT NULL,
      author_role TEXT NOT NULL DEFAULT 'member',
      status TEXT NOT NULL DEFAULT 'active',
      password_expires_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_comments_page_status ON comments(page_path, status);
    CREATE INDEX IF NOT EXISTS idx_comments_author ON comments(author_email, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_comments_created ON comments(created_at DESC);

    CREATE TABLE IF NOT EXISTS comment_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      comment_id INTEGER NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
      action TEXT NOT NULL,
      previous_body TEXT,
      new_body TEXT,
      actor_email TEXT NOT NULL,
      actor_role TEXT NOT NULL DEFAULT 'member',
      password_expires_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_comment_history_comment_id ON comment_history(comment_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS backup_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      filename TEXT NOT NULL UNIQUE,
      backup_date TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      comment_count INTEGER NOT NULL,
      history_count INTEGER NOT NULL,
      trigger_type TEXT NOT NULL DEFAULT 'daily_auto',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_backup_logs_date ON backup_logs(backup_date DESC, created_at DESC);
  `);

  sharedDb = db;
  return db;
}
