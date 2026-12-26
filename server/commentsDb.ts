import fs from 'fs';
import path from 'path';
import { backup, DatabaseSync } from 'node:sqlite';
import {
  AuthorAccessStatus,
  getConfiguredAdminEmail,
  getWhitelistAccessStatus,
  SessionPayload,
  UserRole,
} from './auth.ts';
import { isValidFilename } from './storage.ts';

export type CommentStatus = 'active' | 'resolved' | 'deleted';
export type CommentHistoryAction = 'created' | 'updated' | 'resolved' | 'reopened' | 'deleted';

export interface CommentHistoryRecord {
  id: number;
  commentId: number;
  action: CommentHistoryAction;
  previousBody: string | null;
  newBody: string | null;
  actorLabel: string;
  actorRole: UserRole;
  passwordExpiresAt: string | null;
  createdAt: string;
}

export interface CommentRecord {
  id: number;
  pagePath: string;
  selectedText: string;
  contextPrefix: string;
  contextSuffix: string;
  occurrenceIndex: number;
  body: string;
  authorLabel: string;
  authorKey: string;
  authorRole: UserRole;
  authorAccessStatus: AuthorAccessStatus;
  passwordExpiresAt: string | null;
  currentPasswordExpiresAt: string | null;
  status: CommentStatus;
  canEdit: boolean;
  isOwner: boolean;
  historyCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface CommentUserSummary {
  authorKey: string;
  authorLabel: string;
  authorRole: UserRole;
  authorAccessStatus: AuthorAccessStatus;
  currentPasswordExpiresAt: string | null;
  totalComments: number;
  activeComments: number;
  resolvedComments: number;
  deletedComments: number;
  lastCommentAt: string;
}

export interface BackupRecord {
  id: number;
  filename: string;
  backupDate: string;
  sizeBytes: number;
  commentCount: number;
  historyCount: number;
  triggerType: 'daily_auto' | 'manual';
  createdAt: string;
  existsOnDisk: boolean;
}

interface RawCommentRow {
  id: number;
  page_path: string;
  selected_text: string;
  context_prefix: string;
  context_suffix: string;
  occurrence_index: number;
  body: string;
  author_email: string;
  author_role: string;
  status: string;
  password_expires_at: string | null;
  created_at: string;
  updated_at: string;
  history_count: number;
}

interface RawHistoryRow {
  id: number;
  comment_id: number;
  action: string;
  previous_body: string | null;
  new_body: string | null;
  actor_email: string;
  actor_role: string;
  password_expires_at: string | null;
  created_at: string;
}

interface RawBackupRow {
  id: number;
  filename: string;
  backup_date: string;
  size_bytes: number;
  comment_count: number;
  history_count: number;
  trigger_type: string;
  created_at: string;
}

const ANON_ADMIN_EMAIL = 'admin@modelisation-app.local';
const DB_DIR = path.resolve(process.cwd(), 'workspace', '.db');
const DB_PATH = path.join(DB_DIR, 'comments.sqlite3');
const BACKUPS_DIR = path.join(DB_DIR, 'backups');
const BACKUP_RETENTION_DAYS = 30;
const BACKUP_FILENAME_RE = /^comments-\d{4}-\d{2}-\d{2}(?:-\d{6})?\.sqlite3$/;

let dbInstance: DatabaseSync | null = null;
let dailyBackupTimer: NodeJS.Timeout | null = null;
let backupInFlight = false;

function normalizePagePath(rawPath: string): string {
  const cleaned = rawPath
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/?preview\//i, '')
    .replace(/^\/?current\//i, '')
    .replace(/^\/+/, '')
    .split('#')[0]
    .split('?')[0];
  if (!cleaned || !isValidFilename(cleaned)) {
    throw new Error('Chemin de page invalide pour le commentaire.');
  }
  return cleaned;
}

function getStoredActorEmail(session: SessionPayload): string {
  if (session.role === 'admin' || session.email.trim().toLowerCase() === getConfiguredAdminEmail()) {
    return ANON_ADMIN_EMAIL;
  }
  return session.email.trim().toLowerCase();
}

function formatPublicAuthorLabel(storedEmail: string, role: UserRole): string {
  const clean = storedEmail.trim().toLowerCase();
  if (role === 'admin' || clean === ANON_ADMIN_EMAIL || clean === getConfiguredAdminEmail()) {
    return 'Administrateur';
  }
  return clean;
}

function isCommentOwnedBySession(
  storedAuthorEmail: string,
  storedAuthorRole: UserRole,
  session?: (SessionPayload & { passwordExpiresAt?: string | null }) | null
): boolean {
  if (!session) return false;
  if (storedAuthorRole === 'admin') {
    return session.role === 'admin';
  }
  return session.role !== 'admin' && session.email.trim().toLowerCase() === storedAuthorEmail.trim().toLowerCase();
}

function getDb(): DatabaseSync {
  if (dbInstance) return dbInstance;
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

  dbInstance = db;
  return db;
}

function mapCommentRow(
  row: RawCommentRow,
  session?: (SessionPayload & { passwordExpiresAt?: string | null }) | null
): CommentRecord {
  const role: UserRole = row.author_role === 'admin' ? 'admin' : 'member';
  const access = getWhitelistAccessStatus(row.author_email, role);
  const owned = isCommentOwnedBySession(row.author_email, role, session);
  const status: CommentStatus =
    row.status === 'resolved' || row.status === 'deleted' ? row.status : 'active';

  return {
    id: Number(row.id),
    pagePath: row.page_path,
    selectedText: row.selected_text,
    contextPrefix: row.context_prefix || '',
    contextSuffix: row.context_suffix || '',
    occurrenceIndex: Number(row.occurrence_index || 0),
    body: row.body,
    authorLabel: formatPublicAuthorLabel(row.author_email, role),
    authorKey: role === 'admin' ? ANON_ADMIN_EMAIL : row.author_email.trim().toLowerCase(),
    authorRole: role,
    authorAccessStatus: access.status,
    passwordExpiresAt: row.password_expires_at ?? null,
    currentPasswordExpiresAt: access.currentExpiresAt,
    status,
    isOwner: owned,
    canEdit: owned && status !== 'deleted',
    historyCount: Number(row.history_count || 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function getTodayUtcDateString(date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

function getTimestampSuffix(date = new Date()): string {
  return date.toISOString().slice(11, 19).replace(/:/g, '');
}

function pruneOldDailyBackups(): void {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, filename FROM backup_logs WHERE trigger_type = 'daily_auto' ORDER BY backup_date DESC, created_at DESC`
    )
    .all() as Array<{ id: number; filename: string }>;

  if (rows.length <= BACKUP_RETENTION_DAYS) return;
  const stale = rows.slice(BACKUP_RETENTION_DAYS);
  const deleteStmt = db.prepare(`DELETE FROM backup_logs WHERE id = ?`);

  for (const item of stale) {
    if (BACKUP_FILENAME_RE.test(item.filename)) {
      const target = path.resolve(BACKUPS_DIR, item.filename);
      if (target.startsWith(BACKUPS_DIR + path.sep) && fs.existsSync(target)) {
        try {
          fs.unlinkSync(target);
        } catch {
          // Ignore file removal error
        }
      }
    }
    deleteStmt.run(item.id);
  }
}

export async function runSqliteBackup(triggerType: 'daily_auto' | 'manual'): Promise<BackupRecord> {
  if (backupInFlight) {
    throw new Error('Une sauvegarde SQLite3 est déjà en cours.');
  }
  backupInFlight = true;
  try {
    const db = getDb();
    const now = new Date();
    const today = getTodayUtcDateString(now);

    const filename =
      triggerType === 'daily_auto'
        ? `comments-${today}.sqlite3`
        : `comments-${today}-${getTimestampSuffix(now)}.sqlite3`;

    const destPath = path.resolve(BACKUPS_DIR, filename);
    if (!destPath.startsWith(BACKUPS_DIR + path.sep)) {
      throw new Error('Chemin de sauvegarde invalide.');
    }

    // Online atomic SQLite3 hot backup
    await backup(db, destPath);

    const stats = fs.statSync(destPath);
    const counts = db
      .prepare(
        `SELECT
          (SELECT COUNT(*) FROM comments) AS comment_count,
          (SELECT COUNT(*) FROM comment_history) AS history_count`
      )
      .get() as { comment_count: number; history_count: number };

    const nowIso = now.toISOString();
    db.prepare(
      `INSERT INTO backup_logs (filename, backup_date, size_bytes, comment_count, history_count, trigger_type, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(filename) DO UPDATE SET
         size_bytes = excluded.size_bytes,
         comment_count = excluded.comment_count,
         history_count = excluded.history_count,
         created_at = excluded.created_at`
    ).run(
      filename,
      today,
      stats.size,
      Number(counts.comment_count || 0),
      Number(counts.history_count || 0),
      triggerType,
      nowIso
    );

    if (triggerType === 'daily_auto') {
      pruneOldDailyBackups();
    }

    const saved = db
      .prepare(
        `SELECT id, filename, backup_date, size_bytes, comment_count, history_count, trigger_type, created_at
         FROM backup_logs WHERE filename = ?`
      )
      .get(filename) as unknown as RawBackupRow;

    return {
      id: Number(saved.id),
      filename: saved.filename,
      backupDate: saved.backup_date,
      sizeBytes: Number(saved.size_bytes),
      commentCount: Number(saved.comment_count),
      historyCount: Number(saved.history_count),
      triggerType: saved.trigger_type === 'manual' ? 'manual' : 'daily_auto',
      createdAt: saved.created_at,
      existsOnDisk: fs.existsSync(destPath),
    };
  } finally {
    backupInFlight = false;
  }
}

export async function ensureDailyBackup(): Promise<void> {
  const db = getDb();
  const today = getTodayUtcDateString();
  const expectedFilename = `comments-${today}.sqlite3`;
  const existing = db
    .prepare(`SELECT filename FROM backup_logs WHERE backup_date = ? AND trigger_type = 'daily_auto' LIMIT 1`)
    .get(today) as { filename?: string } | undefined;

  const expectedPath = path.resolve(BACKUPS_DIR, expectedFilename);
  if (existing && fs.existsSync(expectedPath)) {
    return;
  }

  try {
    await runSqliteBackup('daily_auto');
  } catch (err) {
    console.error('[commentsDb] Daily backup error:', err);
  }
}

export function initializeCommentsDatabase(): void {
  getDb();
  void ensureDailyBackup();

  if (!dailyBackupTimer) {
    // Check every hour whether a new UTC day requires a fresh daily SQLite3 backup
    dailyBackupTimer = setInterval(() => {
      void ensureDailyBackup();
    }, 60 * 60 * 1000);
    dailyBackupTimer.unref();
  }
}

export function listComments(params: {
  pagePath?: string;
  authorKey?: string;
  includeDeleted?: boolean;
  session?: (SessionPayload & { passwordExpiresAt?: string | null }) | null;
}): CommentRecord[] {
  const db = getDb();
  const whereClauses: string[] = [];
  const bindValues: Array<string | number> = [];

  if (params.pagePath && params.pagePath.trim()) {
    const cleanPage = normalizePagePath(params.pagePath);
    whereClauses.push('c.page_path = ?');
    bindValues.push(cleanPage);
  }

  if (params.authorKey && params.authorKey.trim()) {
    const cleanAuthor = params.authorKey.trim().toLowerCase();
    const effectiveKey = cleanAuthor === getConfiguredAdminEmail() ? ANON_ADMIN_EMAIL : cleanAuthor;
    whereClauses.push('c.author_email = ?');
    bindValues.push(effectiveKey);
  }

  if (!params.includeDeleted) {
    whereClauses.push(`c.status != 'deleted'`);
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

  const stmt = db.prepare(`
    SELECT
      c.id,
      c.page_path,
      c.selected_text,
      c.context_prefix,
      c.context_suffix,
      c.occurrence_index,
      c.body,
      c.author_email,
      c.author_role,
      c.status,
      c.password_expires_at,
      c.created_at,
      c.updated_at,
      (SELECT COUNT(*) FROM comment_history h WHERE h.comment_id = c.id) AS history_count
    FROM comments c
    ${whereSql}
    ORDER BY c.created_at DESC, c.id DESC
    LIMIT 1000
  `);

  const rows = stmt.all(...bindValues) as unknown as RawCommentRow[];
  return rows.map((row) => mapCommentRow(row, params.session));
}

export function getCommentById(
  id: number,
  session?: (SessionPayload & { passwordExpiresAt?: string | null }) | null
): CommentRecord | null {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT
        c.id,
        c.page_path,
        c.selected_text,
        c.context_prefix,
        c.context_suffix,
        c.occurrence_index,
        c.body,
        c.author_email,
        c.author_role,
        c.status,
        c.password_expires_at,
        c.created_at,
        c.updated_at,
        (SELECT COUNT(*) FROM comment_history h WHERE h.comment_id = c.id) AS history_count
       FROM comments c
       WHERE c.id = ?`
    )
    .get(id) as unknown as RawCommentRow | undefined;

  if (!row) return null;
  return mapCommentRow(row, session);
}

export function createComment(params: {
  pagePath: string;
  selectedText: string;
  contextPrefix?: string;
  contextSuffix?: string;
  occurrenceIndex?: number;
  body: string;
  session: SessionPayload & { passwordExpiresAt: string | null };
}): CommentRecord {
  const db = getDb();
  const cleanPage = normalizePagePath(params.pagePath);
  const selectedText = params.selectedText.trim().slice(0, 500);
  const body = params.body.trim();

  if (!selectedText) {
    throw new Error('Le texte survolé ou sélectionné est requis.');
  }
  if (!body || body.length > 4000) {
    throw new Error('Le commentaire doit contenir entre 1 et 4000 caractères.');
  }

  const contextPrefix = (params.contextPrefix || '').trim().slice(0, 120);
  const contextSuffix = (params.contextSuffix || '').trim().slice(0, 120);
  const occurrenceIndex =
    typeof params.occurrenceIndex === 'number' && Number.isInteger(params.occurrenceIndex) && params.occurrenceIndex >= 0
      ? params.occurrenceIndex
      : 0;

  const actorEmail = getStoredActorEmail(params.session);
  const actorRole: UserRole = params.session.role === 'admin' ? 'admin' : 'member';
  const passwordExpiresAt = params.session.passwordExpiresAt ?? null;
  const nowIso = new Date().toISOString();

  const insertResult = db
    .prepare(
      `INSERT INTO comments (
        page_path,
        selected_text,
        context_prefix,
        context_suffix,
        occurrence_index,
        body,
        author_email,
        author_role,
        status,
        password_expires_at,
        created_at,
        updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`
    )
    .run(
      cleanPage,
      selectedText,
      contextPrefix,
      contextSuffix,
      occurrenceIndex,
      body,
      actorEmail,
      actorRole,
      passwordExpiresAt,
      nowIso,
      nowIso
    );

  const commentId = Number(insertResult.lastInsertRowid);

  db.prepare(
    `INSERT INTO comment_history (
      comment_id,
      action,
      previous_body,
      new_body,
      actor_email,
      actor_role,
      password_expires_at,
      created_at
    ) VALUES (?, 'created', NULL, ?, ?, ?, ?, ?)`
  ).run(commentId, body, actorEmail, actorRole, passwordExpiresAt, nowIso);

  const created = getCommentById(commentId, params.session);
  if (!created) {
    throw new Error('Impossible de relire le commentaire créé.');
  }
  return created;
}

export function updateComment(params: {
  id: number;
  body?: string;
  status?: 'active' | 'resolved';
  session: SessionPayload & { passwordExpiresAt: string | null };
}): CommentRecord {
  const db = getDb();
  const existing = db
    .prepare(
      `SELECT id, body, author_email, author_role, status FROM comments WHERE id = ?`
    )
    .get(params.id) as
    | { id: number; body: string; author_email: string; author_role: string; status: string }
    | undefined;

  if (!existing) {
    throw new Error('Commentaire introuvable.');
  }
  if (existing.status === 'deleted') {
    throw new Error('Ce commentaire a été archivé comme supprimé et ne peut plus être modifié.');
  }

  const authorRole: UserRole = existing.author_role === 'admin' ? 'admin' : 'member';
  if (!isCommentOwnedBySession(existing.author_email, authorRole, params.session)) {
    const err = new Error('Les commentaires des autres utilisateurs sont strictement en lecture seule.');
    (err as Error & { statusCode?: number }).statusCode = 403;
    throw err;
  }

  const nextBody = params.body !== undefined ? params.body.trim() : existing.body;
  if (!nextBody || nextBody.length > 4000) {
    throw new Error('Le commentaire doit contenir entre 1 et 4000 caractères.');
  }

  const nextStatus: 'active' | 'resolved' =
    params.status === 'resolved' || params.status === 'active'
      ? params.status
      : existing.status === 'resolved'
        ? 'resolved'
        : 'active';

  const nowIso = new Date().toISOString();
  const actorEmail = getStoredActorEmail(params.session);
  const actorRole: UserRole = params.session.role === 'admin' ? 'admin' : 'member';
  const passwordExpiresAt = params.session.passwordExpiresAt ?? null;

  let action: CommentHistoryAction = 'updated';
  if (nextStatus !== existing.status) {
    action = nextStatus === 'resolved' ? 'resolved' : 'reopened';
  }

  db.prepare(`UPDATE comments SET body = ?, status = ?, updated_at = ? WHERE id = ?`).run(
    nextBody,
    nextStatus,
    nowIso,
    params.id
  );

  db.prepare(
    `INSERT INTO comment_history (
      comment_id,
      action,
      previous_body,
      new_body,
      actor_email,
      actor_role,
      password_expires_at,
      created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(params.id, action, existing.body, nextBody, actorEmail, actorRole, passwordExpiresAt, nowIso);

  const updated = getCommentById(params.id, params.session);
  if (!updated) {
    throw new Error('Impossible de relire le commentaire mis à jour.');
  }
  return updated;
}

export function softDeleteComment(params: {
  id: number;
  session: SessionPayload & { passwordExpiresAt: string | null };
}): CommentRecord {
  const db = getDb();
  const existing = db
    .prepare(`SELECT id, body, author_email, author_role, status FROM comments WHERE id = ?`)
    .get(params.id) as
    | { id: number; body: string; author_email: string; author_role: string; status: string }
    | undefined;

  if (!existing) {
    throw new Error('Commentaire introuvable.');
  }

  const authorRole: UserRole = existing.author_role === 'admin' ? 'admin' : 'member';
  if (!isCommentOwnedBySession(existing.author_email, authorRole, params.session)) {
    const err = new Error('Les commentaires des autres utilisateurs sont strictement en lecture seule.');
    (err as Error & { statusCode?: number }).statusCode = 403;
    throw err;
  }

  const nowIso = new Date().toISOString();
  const actorEmail = getStoredActorEmail(params.session);
  const actorRole: UserRole = params.session.role === 'admin' ? 'admin' : 'member';
  const passwordExpiresAt = params.session.passwordExpiresAt ?? null;

  db.prepare(`UPDATE comments SET status = 'deleted', updated_at = ? WHERE id = ?`).run(
    nowIso,
    params.id
  );

  db.prepare(
    `INSERT INTO comment_history (
      comment_id,
      action,
      previous_body,
      new_body,
      actor_email,
      actor_role,
      password_expires_at,
      created_at
    ) VALUES (?, 'deleted', ?, NULL, ?, ?, ?, ?)`
  ).run(params.id, existing.body, actorEmail, actorRole, passwordExpiresAt, nowIso);

  const deleted = getCommentById(params.id, params.session);
  if (!deleted) {
    throw new Error('Commentaire introuvable après suppression.');
  }
  return deleted;
}

export function getCommentHistory(commentId: number): CommentHistoryRecord[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, comment_id, action, previous_body, new_body, actor_email, actor_role, password_expires_at, created_at
       FROM comment_history
       WHERE comment_id = ?
       ORDER BY created_at DESC, id DESC`
    )
    .all(commentId) as unknown as RawHistoryRow[];

  return rows.map((row) => {
    const role: UserRole = row.actor_role === 'admin' ? 'admin' : 'member';
    const action: CommentHistoryAction =
      row.action === 'updated' ||
      row.action === 'resolved' ||
      row.action === 'reopened' ||
      row.action === 'deleted'
        ? row.action
        : 'created';
    return {
      id: Number(row.id),
      commentId: Number(row.comment_id),
      action,
      previousBody: row.previous_body ?? null,
      newBody: row.new_body ?? null,
      actorLabel: formatPublicAuthorLabel(row.actor_email, role),
      actorRole: role,
      passwordExpiresAt: row.password_expires_at ?? null,
      createdAt: row.created_at,
    };
  });
}

export function listCommentUserSummaries(): CommentUserSummary[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT
        author_email,
        author_role,
        COUNT(*) AS total_comments,
        SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active_comments,
        SUM(CASE WHEN status = 'resolved' THEN 1 ELSE 0 END) AS resolved_comments,
        SUM(CASE WHEN status = 'deleted' THEN 1 ELSE 0 END) AS deleted_comments,
        MAX(updated_at) AS last_comment_at
       FROM comments
       GROUP BY author_email, author_role
       ORDER BY last_comment_at DESC`
    )
    .all() as Array<{
    author_email: string;
    author_role: string;
    total_comments: number;
    active_comments: number;
    resolved_comments: number;
    deleted_comments: number;
    last_comment_at: string;
  }>;

  return rows.map((row) => {
    const role: UserRole = row.author_role === 'admin' ? 'admin' : 'member';
    const access = getWhitelistAccessStatus(row.author_email, role);
    return {
      authorKey: role === 'admin' ? ANON_ADMIN_EMAIL : row.author_email.trim().toLowerCase(),
      authorLabel: formatPublicAuthorLabel(row.author_email, role),
      authorRole: role,
      authorAccessStatus: access.status,
      currentPasswordExpiresAt: access.currentExpiresAt,
      totalComments: Number(row.total_comments || 0),
      activeComments: Number(row.active_comments || 0),
      resolvedComments: Number(row.resolved_comments || 0),
      deletedComments: Number(row.deleted_comments || 0),
      lastCommentAt: row.last_comment_at,
    };
  });
}

export function getDatabaseSummary(): {
  databaseFile: string;
  databaseSizeBytes: number;
  totalComments: number;
  activeComments: number;
  resolvedComments: number;
  deletedComments: number;
  totalHistoryEvents: number;
  uniqueUsers: number;
  retentionDays: number;
  backups: BackupRecord[];
} {
  const db = getDb();
  const counts = db
    .prepare(
      `SELECT
        COUNT(*) AS total_comments,
        SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active_comments,
        SUM(CASE WHEN status = 'resolved' THEN 1 ELSE 0 END) AS resolved_comments,
        SUM(CASE WHEN status = 'deleted' THEN 1 ELSE 0 END) AS deleted_comments,
        COUNT(DISTINCT author_email) AS unique_users
       FROM comments`
    )
    .get() as {
    total_comments: number;
    active_comments: number;
    resolved_comments: number;
    deleted_comments: number;
    unique_users: number;
  };

  const historyRow = db
    .prepare(`SELECT COUNT(*) AS total_history FROM comment_history`)
    .get() as { total_history: number };

  const backupRows = db
    .prepare(
      `SELECT id, filename, backup_date, size_bytes, comment_count, history_count, trigger_type, created_at
       FROM backup_logs
       ORDER BY backup_date DESC, created_at DESC
       LIMIT 60`
    )
    .all() as unknown as RawBackupRow[];

  const backups: BackupRecord[] = backupRows.map((row) => {
    const fullPath = path.resolve(BACKUPS_DIR, row.filename);
    const existsOnDisk =
      BACKUP_FILENAME_RE.test(row.filename) &&
      fullPath.startsWith(BACKUPS_DIR + path.sep) &&
      fs.existsSync(fullPath);
    return {
      id: Number(row.id),
      filename: row.filename,
      backupDate: row.backup_date,
      sizeBytes: Number(row.size_bytes),
      commentCount: Number(row.comment_count),
      historyCount: Number(row.history_count),
      triggerType: row.trigger_type === 'manual' ? 'manual' : 'daily_auto',
      createdAt: row.created_at,
      existsOnDisk,
    };
  });

  const dbSize = fs.existsSync(DB_PATH) ? fs.statSync(DB_PATH).size : 0;

  return {
    databaseFile: 'workspace/.db/comments.sqlite3',
    databaseSizeBytes: dbSize,
    totalComments: Number(counts.total_comments || 0),
    activeComments: Number(counts.active_comments || 0),
    resolvedComments: Number(counts.resolved_comments || 0),
    deletedComments: Number(counts.deleted_comments || 0),
    totalHistoryEvents: Number(historyRow.total_history || 0),
    uniqueUsers: Number(counts.unique_users || 0),
    retentionDays: BACKUP_RETENTION_DAYS,
    backups,
  };
}

export function resolveSafeBackupFile(filename: string): string {
  const clean = filename.trim();
  if (!BACKUP_FILENAME_RE.test(clean)) {
    throw new Error('Nom de sauvegarde SQLite3 invalide.');
  }
  const resolved = path.resolve(BACKUPS_DIR, clean);
  if (!resolved.startsWith(BACKUPS_DIR + path.sep) || !fs.existsSync(resolved)) {
    throw new Error('Fichier de sauvegarde introuvable.');
  }
  return resolved;
}
