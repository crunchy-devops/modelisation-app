import fs from 'fs';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';
import { logErrorTrace } from './errorLogger.ts';

export const DB_DIR = path.resolve(process.cwd(), 'workspace', '.db');
export const DB_PATH = path.join(DB_DIR, 'comments.sqlite3');
export const BACKUPS_DIR = path.join(DB_DIR, 'backups');

let sharedDb: DatabaseSync | null = null;
let watchdogTimer: NodeJS.Timeout | null = null;
let lastLoopTick = Date.now();
let sqliteWasDown = false;
let ngrokWasDown = false;

export function getSqliteDb(): DatabaseSync {
  if (sharedDb) return sharedDb;

  try {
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

    const existingCols = new Set(
      (
        db.prepare(`PRAGMA table_info(auth_accounts)`).all() as Array<{ name?: string }>
      ).map((col) => String(col.name || ''))
    );

    const migrations: Array<[string, string]> = [
      ['totp_secret_enc', 'ALTER TABLE auth_accounts ADD COLUMN totp_secret_enc TEXT'],
      ['totp_enabled', 'ALTER TABLE auth_accounts ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0'],
      ['totp_enrolled_at', 'ALTER TABLE auth_accounts ADD COLUMN totp_enrolled_at TEXT'],
      ['totp_last_step', 'ALTER TABLE auth_accounts ADD COLUMN totp_last_step INTEGER NOT NULL DEFAULT 0'],
      ['recovery_codes_json', 'ALTER TABLE auth_accounts ADD COLUMN recovery_codes_json TEXT'],
      ['invite_token_hash', 'ALTER TABLE auth_accounts ADD COLUMN invite_token_hash TEXT'],
      ['invite_expires_at', 'ALTER TABLE auth_accounts ADD COLUMN invite_expires_at TEXT'],
      ['account_status', "ALTER TABLE auth_accounts ADD COLUMN account_status TEXT NOT NULL DEFAULT 'active'"],
      ['password_history_json', 'ALTER TABLE auth_accounts ADD COLUMN password_history_json TEXT'],
      ['env_password_hash', 'ALTER TABLE auth_accounts ADD COLUMN env_password_hash TEXT'],
    ];

    for (const [colName, sql] of migrations) {
      if (!existingCols.has(colName)) {
        db.exec(sql);
      }
    }

    sharedDb = db;
    return db;
  } catch (err) {
    sharedDb = null;
    logErrorTrace('SQLITE_ERROR', 'Failed to open or initialize SQLite3 database', err, {
      dbPath: DB_PATH,
    });
    throw err;
  }
}

export function checkSqliteHealth(): { ok: boolean; latencyMs: number; error?: string } {
  const start = Date.now();
  try {
    const db = getSqliteDb();
    const row = db.prepare('SELECT 1 AS ok').get() as { ok?: number } | undefined;
    const latencyMs = Date.now() - start;
    if (!row || row.ok !== 1) {
      throw new Error('SQLite3 health query returned unexpected result.');
    }
    if (sqliteWasDown) {
      console.info(`[${new Date().toISOString()}] [RECOVERY] SQLite3 connection restored (${latencyMs}ms).`);
      sqliteWasDown = false;
    }
    return { ok: true, latencyMs };
  } catch (err) {
    const latencyMs = Date.now() - start;
    sqliteWasDown = true;
    logErrorTrace('SQLITE_ERROR', 'SQLite3 health probe failed or database is unreachable', err, {
      dbPath: DB_PATH,
      latencyMs,
    });
    return {
      ok: false,
      latencyMs,
      error: err instanceof Error ? err.message : 'SQLite3 error',
    };
  }
}

async function probeCompanionContainer(): Promise<void> {
  const probeUrl = process.env.NGROK_CHECK_URL?.trim();
  if (!probeUrl) return;

  try {
    const parsed = new URL(probeUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3500);
    try {
      const res = await fetch(probeUrl, { signal: controller.signal });
      if (!res.ok) {
        throw new Error(`Companion container returned HTTP ${res.status}`);
      }
      if (ngrokWasDown) {
        console.info(`[${new Date().toISOString()}] [RECOVERY] Companion container (${parsed.host}) is responding again.`);
        ngrokWasDown = false;
      }
    } finally {
      clearTimeout(timeout);
    }
  } catch (err) {
    ngrokWasDown = true;
    logErrorTrace(
      'CONTAINER_UNRESPONSIVE',
      'Companion container (modelisation-ngrok) is not responding or connection is down',
      err,
      { target: probeUrl }
    );
  }
}

export function startHealthWatchdog(intervalMs = 30000): void {
  if (watchdogTimer) return;
  lastLoopTick = Date.now();

  watchdogTimer = setInterval(() => {
    const now = Date.now();
    const driftMs = now - lastLoopTick - intervalMs;
    lastLoopTick = now;

    if (driftMs > 4000) {
      logErrorTrace(
        'CONTAINER_UNRESPONSIVE',
        `Container event loop stalled for ${driftMs}ms beyond expected ${intervalMs}ms tick`,
        new Error(`Event loop lag detected: ${driftMs}ms`),
        { driftMs, intervalMs }
      );
    }

    checkSqliteHealth();
    void probeCompanionContainer();
  }, intervalMs);

  watchdogTimer.unref();
}
