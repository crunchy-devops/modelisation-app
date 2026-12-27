import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { isSqliteError, logErrorTrace } from './errorLogger.ts';
import { getSqliteDb } from './sqliteDb.ts';

export type UserRole = 'admin' | 'member';

export interface WhitelistRecord {
  email: string;
  role: UserRole;
  passwordSalt: string;
  passwordHash: string;
  passwordIssuedAt: string;
  passwordExpiresAt: string | null; // null for permanent admin, ISO timestamp (+48h) for whitelisted members
  passwordVersion: number;
  createdAt: string;
  firstLoginAt: string | null;
  lastLoginAt: string | null;
  loginCount: number;
}

export interface PublicWhitelistEntry {
  email: string;
  role: UserRole;
  passwordIssuedAt: string;
  passwordExpiresAt: string | null;
  isExpired: boolean;
  createdAt: string;
}

interface StoredAuthStore {
  adminEmail: string;
  entries: WhitelistRecord[];
}

export interface SessionPayload {
  sid: string;
  email: string;
  role: UserRole;
  pv: number; // passwordVersion for instant invalidation on password reset or removal
  iat: number;
  exp: number;
  nonce: string;
}

export interface PublicSessionInfo {
  sessionId: string;
  email: string;
  role: UserRole;
  issuedAt: string;
  expiresAt: string;
  passwordExpiresAt: string | null;
  passwordVersion: number;
  storageMode: 'memory_bearer_hmac_sha256';
  persistedInSqlite: boolean;
  firstLoginAt: string | null;
  lastLoginAt: string | null;
  loginCount: number;
  isFirstLogin: boolean;
}

export type VerifiedSession = SessionPayload & {
  passwordExpiresAt: string | null;
  sessionInfo: PublicSessionInfo;
};

interface RawAccountRow {
  email: string;
  role: string;
  password_salt: string;
  password_hash: string;
  password_issued_at: string;
  password_expires_at: string | null;
  password_version: number;
  created_at: string;
  first_login_at: string | null;
  last_login_at: string | null;
  login_count: number;
}

interface RawSessionRow {
  session_id: string;
  issued_at: string;
  expires_at: string;
  revoked_at: string | null;
}

export const PASSWORD_VALIDITY_HOURS = 48;
export const PASSWORD_VALIDITY_MS = PASSWORD_VALIDITY_HOURS * 60 * 60 * 1000;
const DEFAULT_ADMIN_EMAIL = 'hmeftah@system-dev.io';

const AUTH_DIR = path.resolve(process.cwd(), 'workspace', '.auth');
const STORE_FILE = path.join(AUTH_DIR, 'whitelist.json');
const LEGACY_ADMIN_FILE = path.join(AUTH_DIR, 'admin.json');

const EMAIL_RE = /^[^\s@\r\n]+@[^\s@\r\n]+\.[^\s@\r\n]+$/;

const SIGNING_KEY_FILE = path.join(AUTH_DIR, '.signing-key');

function loadOrCreateSigningKey(): string {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 32) {
    return process.env.SESSION_SECRET;
  }
  try {
    ensureAuthDir();
    if (fs.existsSync(SIGNING_KEY_FILE)) {
      const stored = fs.readFileSync(SIGNING_KEY_FILE, 'utf8').trim();
      if (stored.length >= 32) {
        return stored;
      }
    }
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(SIGNING_KEY_FILE, generated, { encoding: 'utf8', mode: 0o600 });
    return generated;
  } catch {
    return crypto.randomBytes(32).toString('hex');
  }
}

// Stable HMAC-SHA256 signing key (uses SESSION_SECRET if >= 32 chars, else persisted in workspace/.auth/.signing-key)
const SIGNING_KEY = loadOrCreateSigningKey();

// In-memory cache of revoked nonces (also persisted in SQLite3 auth_sessions.revoked_at)
const revokedNonces = new Set<string>();
let legacyMigrationChecked = false;

function ensureAuthDir(): void {
  fs.mkdirSync(AUTH_DIR, { recursive: true, mode: 0o700 });
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function hashNonce(nonce: string): string {
  return crypto.createHash('sha256').update(nonce).digest('hex');
}

function getEnvAdminEmail(): string {
  const raw = process.env.ADMIN_EMAIL?.trim() || process.env.admin_email?.trim() || '';
  return raw ? normalizeEmail(raw) : '';
}

function getEnvAdminPassword(): string {
  return process.env.ADMIN_PASSWORD?.trim() || process.env.admin_password?.trim() || '';
}

export function getConfiguredAdminEmail(): string {
  return getEnvAdminEmail() || DEFAULT_ADMIN_EMAIL;
}

export function isValidEmail(email: string): boolean {
  return EMAIL_RE.test(normalizeEmail(email));
}

export function hashPassword(password: string): { salt: string; hash: string } {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash };
}

function verifyScryptPassword(password: string, salt: string, storedHex: string): boolean {
  if (!salt || !storedHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const stored = Buffer.from(storedHex, 'hex');
  return derived.length === stored.length && crypto.timingSafeEqual(derived, stored);
}

export function generateTemporaryPassword(length = 14): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const chars: string[] = [];
  for (let i = 0; i < length; i++) {
    chars.push(alphabet[crypto.randomInt(0, alphabet.length)]);
  }
  return chars.join('');
}

function mapAccountRow(row: RawAccountRow): WhitelistRecord {
  return {
    email: normalizeEmail(row.email),
    role: row.role === 'admin' ? 'admin' : 'member',
    passwordSalt: row.password_salt,
    passwordHash: row.password_hash,
    passwordIssuedAt: row.password_issued_at,
    passwordExpiresAt: row.password_expires_at ?? null,
    passwordVersion: Number(row.password_version || 1),
    createdAt: row.created_at,
    firstLoginAt: row.first_login_at ?? null,
    lastLoginAt: row.last_login_at ?? null,
    loginCount: Number(row.login_count || 0),
  };
}

function upsertAccountInSqlite(record: WhitelistRecord): void {
  const db = getSqliteDb();
  db.prepare(
    `INSERT INTO auth_accounts (
      email,
      role,
      password_salt,
      password_hash,
      password_issued_at,
      password_expires_at,
      password_version,
      created_at,
      first_login_at,
      last_login_at,
      login_count
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(email) DO UPDATE SET
      role = excluded.role,
      password_salt = excluded.password_salt,
      password_hash = excluded.password_hash,
      password_issued_at = excluded.password_issued_at,
      password_expires_at = excluded.password_expires_at,
      password_version = excluded.password_version,
      first_login_at = COALESCE(auth_accounts.first_login_at, excluded.first_login_at),
      last_login_at = COALESCE(excluded.last_login_at, auth_accounts.last_login_at),
      login_count = MAX(auth_accounts.login_count, excluded.login_count)`
  ).run(
    normalizeEmail(record.email),
    record.role,
    record.passwordSalt,
    record.passwordHash,
    record.passwordIssuedAt,
    record.passwordExpiresAt,
    record.passwordVersion,
    record.createdAt,
    record.firstLoginAt,
    record.lastLoginAt,
    record.loginCount
  );
}

function syncLegacyJsonSnapshot(entries: WhitelistRecord[]): void {
  const adminEntry = entries.find((entry) => entry.role === 'admin');
  if (!adminEntry) return;
  try {
    ensureAuthDir();
    const snapshot: StoredAuthStore = {
      adminEmail: adminEntry.email,
      entries,
    };
    fs.writeFileSync(STORE_FILE, JSON.stringify(snapshot, null, 2), { encoding: 'utf8', mode: 0o600 });
  } catch {
    // SQLite3 is the primary durable store; ignore mirror errors if .auth is read-only
  }
}

function migrateLegacyFilesIfNeeded(): void {
  if (legacyMigrationChecked) return;
  legacyMigrationChecked = true;

  const db = getSqliteDb();
  const countRow = db.prepare(`SELECT COUNT(*) AS cnt FROM auth_accounts`).get() as { cnt: number };
  if (Number(countRow.cnt || 0) > 0) return;

  try {
    if (fs.existsSync(STORE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8')) as Partial<StoredAuthStore>;
      if (Array.isArray(parsed.entries) && parsed.entries.length > 0) {
        for (const item of parsed.entries) {
          if (!item.email || !item.passwordSalt || !item.passwordHash) continue;
          upsertAccountInSqlite({
            email: normalizeEmail(item.email),
            role: item.role === 'admin' ? 'admin' : 'member',
            passwordSalt: item.passwordSalt,
            passwordHash: item.passwordHash,
            passwordIssuedAt: item.passwordIssuedAt || item.createdAt || new Date().toISOString(),
            passwordExpiresAt: item.role === 'admin' ? null : (item.passwordExpiresAt ?? null),
            passwordVersion: Number(item.passwordVersion || 1),
            createdAt: item.createdAt || new Date().toISOString(),
            firstLoginAt: item.firstLoginAt ?? null,
            lastLoginAt: item.lastLoginAt ?? null,
            loginCount: Number(item.loginCount || 0),
          });
        }
        return;
      }
    }

    if (fs.existsSync(LEGACY_ADMIN_FILE)) {
      const legacy = JSON.parse(fs.readFileSync(LEGACY_ADMIN_FILE, 'utf8')) as {
        email?: string;
        passwordSalt?: string;
        passwordHash?: string;
        createdAt?: string;
      };
      if (legacy.email && legacy.passwordSalt && legacy.passwordHash) {
        const nowIso = new Date().toISOString();
        upsertAccountInSqlite({
          email: normalizeEmail(legacy.email),
          role: 'admin',
          passwordSalt: legacy.passwordSalt,
          passwordHash: legacy.passwordHash,
          passwordIssuedAt: legacy.createdAt || nowIso,
          passwordExpiresAt: null,
          passwordVersion: 1,
          createdAt: legacy.createdAt || nowIso,
          firstLoginAt: null,
          lastLoginAt: null,
          loginCount: 0,
        });
      }
    }
  } catch {
    // Ignore malformed legacy JSON files
  }
}

function loadAllAccounts(): WhitelistRecord[] {
  migrateLegacyFilesIfNeeded();
  const db = getSqliteDb();
  const rows = db
    .prepare(
      `SELECT
        email,
        role,
        password_salt,
        password_hash,
        password_issued_at,
        password_expires_at,
        password_version,
        created_at,
        first_login_at,
        last_login_at,
        login_count
       FROM auth_accounts
       ORDER BY CASE WHEN role = 'admin' THEN 0 ELSE 1 END, email ASC`
    )
    .all() as unknown as RawAccountRow[];
  return rows.map(mapAccountRow);
}

function findAccountByEmail(email: string): WhitelistRecord | null {
  migrateLegacyFilesIfNeeded();
  const db = getSqliteDb();
  const row = db
    .prepare(
      `SELECT
        email,
        role,
        password_salt,
        password_hash,
        password_issued_at,
        password_expires_at,
        password_version,
        created_at,
        first_login_at,
        last_login_at,
        login_count
       FROM auth_accounts
       WHERE email = ?`
    )
    .get(normalizeEmail(email)) as unknown as RawAccountRow | undefined;
  return row ? mapAccountRow(row) : null;
}

function findAdminAccount(): WhitelistRecord | null {
  migrateLegacyFilesIfNeeded();
  const db = getSqliteDb();
  const row = db
    .prepare(
      `SELECT
        email,
        role,
        password_salt,
        password_hash,
        password_issued_at,
        password_expires_at,
        password_version,
        created_at,
        first_login_at,
        last_login_at,
        login_count
       FROM auth_accounts
       WHERE role = 'admin'
       LIMIT 1`
    )
    .get() as unknown as RawAccountRow | undefined;
  return row ? mapAccountRow(row) : null;
}

export function syncAdminFromEnv(): { synced: boolean; source: 'env' | 'sqlite' | 'none' } {
  const envEmail = getEnvAdminEmail();
  const envPassword = getEnvAdminPassword();
  const existingAdmin = findAdminAccount();

  if (!envPassword) {
    return { synced: false, source: existingAdmin ? 'sqlite' : 'none' };
  }

  const targetEmail = envEmail || getConfiguredAdminEmail();
  if (!isValidEmail(targetEmail)) {
    console.warn('[auth] ADMIN_EMAIL/admin_email in .env is not a valid email address; skipping .env admin sync.');
    return { synced: false, source: existingAdmin ? 'sqlite' : 'none' };
  }

  const nowIso = new Date().toISOString();
  const db = getSqliteDb();

  if (!existingAdmin) {
    const { salt, hash } = hashPassword(envPassword);
    const adminEntry: WhitelistRecord = {
      email: targetEmail,
      role: 'admin',
      passwordSalt: salt,
      passwordHash: hash,
      passwordIssuedAt: nowIso,
      passwordExpiresAt: null,
      passwordVersion: 1,
      createdAt: nowIso,
      firstLoginAt: null,
      lastLoginAt: null,
      loginCount: 0,
    };
    upsertAccountInSqlite(adminEntry);
    syncLegacyJsonSnapshot(loadAllAccounts());
    return { synced: true, source: 'env' };
  }

  const emailChanged = existingAdmin.email !== targetEmail;
  const passwordChanged = !verifyScryptPassword(
    envPassword,
    existingAdmin.passwordSalt,
    existingAdmin.passwordHash
  );

  if (emailChanged || passwordChanged) {
    const { salt, hash } = passwordChanged
      ? hashPassword(envPassword)
      : { salt: existingAdmin.passwordSalt, hash: existingAdmin.passwordHash };
    const nextVersion = existingAdmin.passwordVersion + 1;

    if (emailChanged) {
      db.prepare(`DELETE FROM auth_accounts WHERE role = 'admin'`).run();
      upsertAccountInSqlite({
        ...existingAdmin,
        email: targetEmail,
        passwordSalt: salt,
        passwordHash: hash,
        passwordIssuedAt: nowIso,
        passwordExpiresAt: null,
        passwordVersion: nextVersion,
      });
    } else {
      db.prepare(
        `UPDATE auth_accounts
         SET password_salt = ?,
             password_hash = ?,
             password_issued_at = ?,
             password_version = ?
         WHERE email = ? AND role = 'admin'`
      ).run(salt, hash, nowIso, nextVersion, existingAdmin.email);
    }
    syncLegacyJsonSnapshot(loadAllAccounts());
  }

  return { synced: true, source: 'env' };
}

export function getAuthConfigSummary(): {
  configured: boolean;
  whitelistCount: number;
} {
  const accounts = loadAllAccounts();
  const hasAdmin = accounts.some((entry) => entry.role === 'admin');
  const memberCount = accounts.filter((entry) => entry.role !== 'admin').length;
  return {
    configured: hasAdmin,
    whitelistCount: memberCount,
  };
}

function buildPublicSessionInfo(
  payload: SessionPayload,
  entry: WhitelistRecord,
  isFirstLogin = false
): PublicSessionInfo {
  return {
    sessionId: payload.sid,
    email: entry.email,
    role: entry.role,
    issuedAt: new Date(payload.iat).toISOString(),
    expiresAt: new Date(payload.exp).toISOString(),
    passwordExpiresAt: entry.passwordExpiresAt,
    passwordVersion: entry.passwordVersion,
    storageMode: 'memory_bearer_hmac_sha256',
    persistedInSqlite: true,
    firstLoginAt: entry.firstLoginAt,
    lastLoginAt: entry.lastLoginAt,
    loginCount: entry.loginCount,
    isFirstLogin,
  };
}

function signAndPersistSession(
  entry: WhitelistRecord,
  isFirstLogin = false
): { token: string; exp: number; sessionInfo: PublicSessionInfo } {
  const now = Date.now();
  let exp = now + PASSWORD_VALIDITY_MS;
  if (entry.passwordExpiresAt) {
    const passExp = Date.parse(entry.passwordExpiresAt);
    if (!Number.isNaN(passExp)) {
      exp = Math.min(exp, passExp);
    }
  }

  const sid = `ses_${crypto.randomBytes(6).toString('hex')}`;
  const nonce = crypto.randomBytes(16).toString('hex');
  const payload: SessionPayload = {
    sid,
    email: entry.email,
    role: entry.role,
    pv: entry.passwordVersion,
    iat: now,
    exp,
    nonce,
  };

  const db = getSqliteDb();
  db.prepare(
    `INSERT INTO auth_sessions (
      session_id,
      nonce_hash,
      email,
      role,
      password_version,
      issued_at,
      expires_at,
      password_expires_at,
      revoked_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`
  ).run(
    sid,
    hashNonce(nonce),
    entry.email,
    entry.role,
    entry.passwordVersion,
    new Date(now).toISOString(),
    new Date(exp).toISOString(),
    entry.passwordExpiresAt
  );

  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SIGNING_KEY).update(encoded).digest('base64url');
  return {
    token: `${encoded}.${sig}`,
    exp,
    sessionInfo: buildPublicSessionInfo(payload, entry, isFirstLogin),
  };
}

export type SessionVerifyFailureReason =
  | 'missing'
  | 'malformed'
  | 'signature_mismatch'
  | 'expired'
  | 'revoked'
  | 'account_missing'
  | 'password_version_mismatch'
  | 'password_expired'
  | 'internal_error';

export function verifySessionTokenWithReason(token: string | undefined): {
  session: VerifiedSession | null;
  reason?: SessionVerifyFailureReason;
} {
  if (!token) return { session: null, reason: 'missing' };
  if (!token.includes('.')) return { session: null, reason: 'malformed' };
  const parts = token.split('.');
  if (parts.length !== 2) return { session: null, reason: 'malformed' };
  const [encoded, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', SIGNING_KEY).update(encoded).digest('base64url');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return { session: null, reason: 'signature_mismatch' };
  }

  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Partial<SessionPayload>;
    if (!payload.email || !payload.exp || !payload.nonce) {
      return { session: null, reason: 'malformed' };
    }
    if (payload.exp < Date.now()) {
      return { session: null, reason: 'expired' };
    }
    if (revokedNonces.has(payload.nonce)) {
      return { session: null, reason: 'revoked' };
    }

    // Live check against SQLite3 auth_sessions for persistent logout revocation
    const db = getSqliteDb();
    const sessionRow = db
      .prepare(`SELECT session_id, issued_at, expires_at, revoked_at FROM auth_sessions WHERE nonce_hash = ? LIMIT 1`)
      .get(hashNonce(payload.nonce)) as unknown as RawSessionRow | undefined;
    if (sessionRow?.revoked_at) {
      revokedNonces.add(payload.nonce);
      return { session: null, reason: 'revoked' };
    }

    // Live check against SQLite3 auth_accounts so removals and password resets revoke sessions immediately
    const entry = findAccountByEmail(payload.email);
    if (!entry) return { session: null, reason: 'account_missing' };
    if (entry.passwordVersion !== payload.pv) return { session: null, reason: 'password_version_mismatch' };
    if (entry.passwordExpiresAt && Date.parse(entry.passwordExpiresAt) <= Date.now()) {
      return { session: null, reason: 'password_expired' };
    }

    const fullPayload: SessionPayload = {
      sid: payload.sid || sessionRow?.session_id || 'ses_active',
      email: entry.email,
      role: entry.role,
      pv: entry.passwordVersion,
      iat: typeof payload.iat === 'number' ? payload.iat : Date.now(),
      exp: payload.exp,
      nonce: payload.nonce,
    };

    return {
      session: {
        ...fullPayload,
        passwordExpiresAt: entry.passwordExpiresAt,
        sessionInfo: buildPublicSessionInfo(fullPayload, entry, entry.loginCount <= 1),
      },
    };
  } catch (err) {
    if (isSqliteError(err)) {
      logErrorTrace('SQLITE_ERROR', 'SQLite3 failure while verifying session token', err);
    }
    return { session: null, reason: 'internal_error' };
  }
}

export function verifySessionToken(token: string | undefined): VerifiedSession | null {
  return verifySessionTokenWithReason(token).session;
}

export function revokeSessionToken(token: string | undefined): void {
  const payload = verifySessionToken(token);
  if (payload?.nonce) {
    revokedNonces.add(payload.nonce);
    try {
      const db = getSqliteDb();
      db.prepare(`UPDATE auth_sessions SET revoked_at = ? WHERE nonce_hash = ?`).run(
        new Date().toISOString(),
        hashNonce(payload.nonce)
      );
    } catch (err) {
      logErrorTrace('SQLITE_ERROR', 'SQLite3 failure while revoking session token', err, {
        sessionId: payload.sid,
      });
    }
  }
}

export function setupAdminAccount(
  email: string,
  password: string
): {
  email: string;
  role: UserRole;
  token: string;
  passwordExpiresAt: string | null;
  session: PublicSessionInfo;
} {
  if (findAdminAccount()) {
    throw new Error('Un administrateur est déjà configuré dans la base SQLite3.');
  }
  const cleanEmail = normalizeEmail(email);
  if (!isValidEmail(cleanEmail)) {
    throw new Error('Adresse e-mail invalide.');
  }
  if (cleanEmail !== getConfiguredAdminEmail()) {
    throw new Error('Adresse e-mail non autorisée pour initialiser le compte administrateur.');
  }
  if (password.length < 8) {
    throw new Error('Le mot de passe administrateur doit contenir au moins 8 caractères.');
  }

  const nowIso = new Date().toISOString();
  const { salt, hash } = hashPassword(password);
  const adminEntry: WhitelistRecord = {
    email: cleanEmail,
    role: 'admin',
    passwordSalt: salt,
    passwordHash: hash,
    passwordIssuedAt: nowIso,
    passwordExpiresAt: null,
    passwordVersion: 1,
    createdAt: nowIso,
    firstLoginAt: nowIso,
    lastLoginAt: nowIso,
    loginCount: 1,
  };

  upsertAccountInSqlite(adminEntry);
  syncLegacyJsonSnapshot(loadAllAccounts());

  const { token, sessionInfo } = signAndPersistSession(adminEntry, true);
  return {
    email: adminEntry.email,
    role: adminEntry.role,
    token,
    passwordExpiresAt: null,
    session: sessionInfo,
  };
}

export function loginWithWhitelist(
  email: string,
  password: string
): {
  email: string;
  role: UserRole;
  token: string;
  passwordExpiresAt: string | null;
  session: PublicSessionInfo;
} {
  const cleanEmail = normalizeEmail(email);
  const envAdminPass = getEnvAdminPassword();
  let entry = findAccountByEmail(cleanEmail);

  // First connection bootstrap when ADMIN_PASSWORD/admin_password is supplied via environment variables
  if (!entry && !findAdminAccount() && cleanEmail === getConfiguredAdminEmail() && envAdminPass) {
    const providedBuf = Buffer.from(password, 'utf8');
    const expectedBuf = Buffer.from(envAdminPass, 'utf8');
    if (providedBuf.length === expectedBuf.length && crypto.timingSafeEqual(providedBuf, expectedBuf)) {
      return setupAdminAccount(cleanEmail, password);
    }
  }

  if (!findAdminAccount()) {
    throw new Error('Aucun compte administrateur configuré.');
  }

  if (!entry) {
    throw new Error('Adresse e-mail absente de la liste blanche ou mot de passe invalide.');
  }

  const passwordValid = verifyScryptPassword(password, entry.passwordSalt, entry.passwordHash);

  if (!passwordValid) {
    throw new Error('Adresse e-mail absente de la liste blanche ou mot de passe invalide.');
  }

  if (entry.passwordExpiresAt && Date.parse(entry.passwordExpiresAt) <= Date.now()) {
    throw new Error(
      'Ce mot de passe a expiré (validité 48h dépassée). Demandez un nouveau mot de passe à l’administrateur.'
    );
  }

  const nowIso = new Date().toISOString();
  const isFirstLogin = !entry.firstLoginAt || entry.loginCount === 0;
  const nextFirstLoginAt = entry.firstLoginAt || nowIso;
  const nextLoginCount = entry.loginCount + 1;

  const db = getSqliteDb();
  db.prepare(
    `UPDATE auth_accounts
     SET first_login_at = COALESCE(first_login_at, ?),
         last_login_at = ?,
         login_count = login_count + 1
     WHERE email = ?`
  ).run(nextFirstLoginAt, nowIso, entry.email);

  entry = {
    ...entry,
    firstLoginAt: nextFirstLoginAt,
    lastLoginAt: nowIso,
    loginCount: nextLoginCount,
  };
  syncLegacyJsonSnapshot(loadAllAccounts());

  const { token, sessionInfo } = signAndPersistSession(entry, isFirstLogin);
  return {
    email: entry.email,
    role: entry.role,
    token,
    passwordExpiresAt: entry.passwordExpiresAt,
    session: sessionInfo,
  };
}

export function listWhitelistEntries(): PublicWhitelistEntry[] {
  const accounts = loadAllAccounts();
  const now = Date.now();
  return accounts
    .map((entry) => ({
      email: entry.email,
      role: entry.role,
      passwordIssuedAt: entry.passwordIssuedAt,
      passwordExpiresAt: entry.passwordExpiresAt,
      isExpired: entry.passwordExpiresAt ? Date.parse(entry.passwordExpiresAt) <= now : false,
      createdAt: entry.createdAt,
    }))
    .sort((a, b) => {
      if (a.role === 'admin' && b.role !== 'admin') return -1;
      if (a.role !== 'admin' && b.role === 'admin') return 1;
      return a.email.localeCompare(b.email);
    });
}

export function updateAdminWhitelistAccount(params: {
  email?: string;
  password?: string;
}): {
  entry: PublicWhitelistEntry;
  entries: PublicWhitelistEntry[];
  token: string;
  session: PublicSessionInfo;
} {
  const existingAdmin = findAdminAccount();
  if (!existingAdmin) {
    throw new Error('Compte administrateur non initialisé.');
  }

  const nextEmail =
    typeof params.email === 'string' && params.email.trim()
      ? normalizeEmail(params.email)
      : existingAdmin.email;
  if (!isValidEmail(nextEmail)) {
    throw new Error('Adresse e-mail administrateur invalide.');
  }

  const conflicting = findAccountByEmail(nextEmail);
  if (conflicting && conflicting.role !== 'admin') {
    throw new Error('Cette adresse e-mail appartient déjà à un utilisateur temporaire 48h.');
  }

  const providedPassword = typeof params.password === 'string' ? params.password.trim() : '';
  if (providedPassword.length > 0 && providedPassword.length < 8) {
    throw new Error('Le mot de passe administrateur doit contenir au moins 8 caractères.');
  }

  const nowIso = new Date().toISOString();
  const { salt, hash } =
    providedPassword.length >= 8
      ? hashPassword(providedPassword)
      : { salt: existingAdmin.passwordSalt, hash: existingAdmin.passwordHash };

  const updatedAdmin: WhitelistRecord = {
    ...existingAdmin,
    email: nextEmail,
    passwordSalt: salt,
    passwordHash: hash,
    passwordIssuedAt: providedPassword.length >= 8 ? nowIso : existingAdmin.passwordIssuedAt,
    passwordExpiresAt: null,
    passwordVersion: existingAdmin.passwordVersion + 1,
  };

  const db = getSqliteDb();
  if (nextEmail !== existingAdmin.email) {
    db.prepare(`DELETE FROM auth_accounts WHERE role = 'admin'`).run();
    upsertAccountInSqlite(updatedAdmin);
  } else {
    db.prepare(
      `UPDATE auth_accounts
       SET password_salt = ?,
           password_hash = ?,
           password_issued_at = ?,
           password_version = ?
       WHERE email = ? AND role = 'admin'`
    ).run(
      updatedAdmin.passwordSalt,
      updatedAdmin.passwordHash,
      updatedAdmin.passwordIssuedAt,
      updatedAdmin.passwordVersion,
      updatedAdmin.email
    );
  }

  syncLegacyJsonSnapshot(loadAllAccounts());
  const { token, sessionInfo } = signAndPersistSession(updatedAdmin, false);

  return {
    entry: {
      email: updatedAdmin.email,
      role: updatedAdmin.role,
      passwordIssuedAt: updatedAdmin.passwordIssuedAt,
      passwordExpiresAt: null,
      isExpired: false,
      createdAt: updatedAdmin.createdAt,
    },
    entries: listWhitelistEntries(),
    token,
    session: sessionInfo,
  };
}

export function upsertWhitelistMember(params: {
  email: string;
  password?: string;
}): { entry: PublicWhitelistEntry; issuedPassword: string } {
  if (!findAdminAccount()) {
    throw new Error('Compte administrateur non initialisé.');
  }

  const cleanEmail = normalizeEmail(params.email);
  if (!isValidEmail(cleanEmail)) {
    throw new Error('Adresse e-mail invalide.');
  }

  const existing = findAccountByEmail(cleanEmail);
  if (cleanEmail === getConfiguredAdminEmail() || existing?.role === 'admin') {
    throw new Error('Le compte administrateur principal ne peut pas être remplacé par un accès temporaire 48h.');
  }

  const provided = typeof params.password === 'string' ? params.password.trim() : '';
  if (provided.length > 0 && provided.length < 6) {
    throw new Error('Le mot de passe temporaire doit contenir au moins 6 caractères.');
  }

  const finalPassword = provided.length >= 6 ? provided : generateTemporaryPassword(14);
  const { salt, hash } = hashPassword(finalPassword);
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const expiresIso = new Date(now + PASSWORD_VALIDITY_MS).toISOString();

  const updated: WhitelistRecord = existing
    ? {
        ...existing,
        passwordSalt: salt,
        passwordHash: hash,
        passwordIssuedAt: nowIso,
        passwordExpiresAt: expiresIso,
        passwordVersion: existing.passwordVersion + 1,
      }
    : {
        email: cleanEmail,
        role: 'member',
        passwordSalt: salt,
        passwordHash: hash,
        passwordIssuedAt: nowIso,
        passwordExpiresAt: expiresIso,
        passwordVersion: 1,
        createdAt: nowIso,
        firstLoginAt: null,
        lastLoginAt: null,
        loginCount: 0,
      };

  upsertAccountInSqlite(updated);
  syncLegacyJsonSnapshot(loadAllAccounts());

  return {
    entry: {
      email: updated.email,
      role: updated.role,
      passwordIssuedAt: updated.passwordIssuedAt,
      passwordExpiresAt: updated.passwordExpiresAt,
      isExpired: false,
      createdAt: updated.createdAt,
    },
    issuedPassword: finalPassword,
  };
}

export function removeWhitelistMember(email: string): void {
  if (!findAdminAccount()) {
    throw new Error('Compte administrateur non initialisé.');
  }
  const cleanEmail = normalizeEmail(email);
  const target = findAccountByEmail(cleanEmail);
  if (!target) {
    throw new Error(`Adresse introuvable dans la liste blanche : ${cleanEmail}`);
  }
  if (target.role === 'admin') {
    throw new Error('Impossible de supprimer l’administrateur principal de la liste blanche.');
  }

  const db = getSqliteDb();
  db.prepare(`DELETE FROM auth_accounts WHERE email = ? AND role != 'admin'`).run(cleanEmail);
  db.prepare(`UPDATE auth_sessions SET revoked_at = COALESCE(revoked_at, ?) WHERE email = ?`).run(
    new Date().toISOString(),
    cleanEmail
  );
  syncLegacyJsonSnapshot(loadAllAccounts());
}

export type AuthorAccessStatus = 'admin' | 'active' | 'expired' | 'revoked';

export function getWhitelistAccessStatus(email: string, role?: UserRole): {
  status: AuthorAccessStatus;
  currentExpiresAt: string | null;
} {
  if (role === 'admin' || normalizeEmail(email) === 'admin@modelisation-app.local' || normalizeEmail(email) === getConfiguredAdminEmail()) {
    return { status: 'admin', currentExpiresAt: null };
  }
  const entry = findAccountByEmail(email);
  if (!entry) {
    return { status: 'revoked', currentExpiresAt: null };
  }
  if (entry.role === 'admin') {
    return { status: 'admin', currentExpiresAt: null };
  }
  if (entry.passwordExpiresAt && Date.parse(entry.passwordExpiresAt) <= Date.now()) {
    return { status: 'expired', currentExpiresAt: entry.passwordExpiresAt };
  }
  return { status: 'active', currentExpiresAt: entry.passwordExpiresAt };
}
