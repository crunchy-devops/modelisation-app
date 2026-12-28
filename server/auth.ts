import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { isSqliteError, logErrorTrace } from './errorLogger.ts';
import { getSqliteDb } from './sqliteDb.ts';
import {
  buildOtpAuthUri,
  decryptTotpSecret,
  encryptTotpSecret,
  formatBase32ForDisplay,
  generateInviteCode,
  generateQrCodeDataUrl,
  generateRecoveryCodes,
  generateTotpSecret,
  normalizeRecoveryCode,
  verifyTotpCode,
} from './totp.ts';

export type UserRole = 'admin' | 'member';
export type AccountStatus = 'active' | 'pending_enrollment';

interface HashedRecoveryCode {
  salt: string;
  hash: string;
}

export interface WhitelistRecord {
  email: string;
  role: UserRole;
  passwordSalt: string;
  passwordHash: string;
  passwordIssuedAt: string;
  passwordExpiresAt: string | null;
  passwordVersion: number;
  createdAt: string;
  firstLoginAt: string | null;
  lastLoginAt: string | null;
  loginCount: number;
  totpSecretEnc: string | null;
  totpEnabled: boolean;
  totpEnrolledAt: string | null;
  totpLastStep: number;
  recoveryCodes: HashedRecoveryCode[];
  passwordHistory: HashedRecoveryCode[];
  envPasswordHash: string | null;
  inviteTokenHash: string | null;
  inviteExpiresAt: string | null;
  accountStatus: AccountStatus;
}

export interface PublicWhitelistEntry {
  email: string;
  role: UserRole;
  accountStatus: AccountStatus;
  totpEnabled: boolean;
  totpEnrolledAt: string | null;
  inviteExpiresAt: string | null;
  inviteExpired: boolean;
  recoveryCodesRemaining: number;
  lastLoginAt: string | null;
  loginCount: number;
  passwordIssuedAt: string;
  passwordExpiresAt: string | null;
  passwordExpired: boolean;
  passwordRotationDays: number;
  daysUntilPasswordRotation: number | null;
  isExpired: boolean;
  createdAt: string;
}

export interface SessionPayload {
  sid: string;
  email: string;
  role: UserRole;
  pv: number;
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
  passwordRotationDays: number;
  daysUntilPasswordRotation: number | null;
  passwordRotationDueSoon: boolean;
  passwordVersion: number;
  twoFactorEnabled: boolean;
  twoFactorEnrolledAt: string | null;
  storageMode: 'http_only_cookie_hmac_sha256';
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
  totp_secret_enc: string | null;
  totp_enabled: number | null;
  totp_enrolled_at: string | null;
  totp_last_step: number | null;
  recovery_codes_json: string | null;
  password_history_json: string | null;
  env_password_hash: string | null;
  invite_token_hash: string | null;
  invite_expires_at: string | null;
  account_status: string | null;
}

interface RawSessionRow {
  session_id: string;
  issued_at: string;
  expires_at: string;
  revoked_at: string | null;
}

interface StoredAuthStore {
  adminEmail: string;
  entries: Array<{
    email: string;
    role: UserRole;
    accountStatus: AccountStatus;
    totpEnabled: boolean;
    createdAt: string;
  }>;
}

export class RateLimitError extends Error {
  readonly retryAfterSeconds: number;
  constructor(message: string, retryAfterSeconds: number) {
    super(message);
    this.name = 'RateLimitError';
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

const parsedRotationDays = Number(process.env.PASSWORD_ROTATION_DAYS);
export const PASSWORD_ROTATION_DAYS =
  Number.isInteger(parsedRotationDays) && parsedRotationDays >= 1 && parsedRotationDays <= 365
    ? parsedRotationDays
    : 30;
export const PASSWORD_ROTATION_MS = PASSWORD_ROTATION_DAYS * 24 * 60 * 60 * 1000;
const PASSWORD_ROTATION_TOKEN_TTL_MS = 10 * 60 * 1000;
const PASSWORD_HISTORY_LIMIT = 5;

export const SESSION_TTL_HOURS = 48;
export const SESSION_TTL_MS = SESSION_TTL_HOURS * 60 * 60 * 1000;
export const INVITE_VALIDITY_DAYS = 7;
export const INVITE_VALIDITY_MS = INVITE_VALIDITY_DAYS * 24 * 60 * 60 * 1000;
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const ENROLLMENT_TTL_MS = 15 * 60 * 1000;
const TOTP_ISSUER = 'modelisation-app';
const DEFAULT_ADMIN_EMAIL = 'hmeftah@system-dev.io';

const AUTH_DIR = path.resolve(process.cwd(), 'workspace', '.auth');
const STORE_FILE = path.join(AUTH_DIR, 'whitelist.json');
const LEGACY_ADMIN_FILE = path.join(AUTH_DIR, 'admin.json');
const SIGNING_KEY_FILE = path.join(AUTH_DIR, '.signing-key');

const EMAIL_RE = /^[^\s@\r\n]+@[^\s@\r\n]+\.[^\s@\r\n]+$/;

function ensureAuthDir(): void {
  fs.mkdirSync(AUTH_DIR, { recursive: true, mode: 0o700 });
}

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

const SIGNING_KEY = loadOrCreateSigningKey();

const revokedNonces = new Set<string>();
let legacyMigrationChecked = false;

// Sliding-window rate limiter for login and 2FA verification attempts
const attemptBuckets = new Map<string, number[]>();
const RATE_WINDOW_MS = 5 * 60 * 1000;

function checkRateLimit(bucketKey: string, maxAttempts: number, label: string): void {
  const now = Date.now();
  const recent = (attemptBuckets.get(bucketKey) || []).filter((ts) => now - ts < RATE_WINDOW_MS);
  if (recent.length >= maxAttempts) {
    const oldest = recent[0];
    const retryAfterSec = Math.max(1, Math.ceil((RATE_WINDOW_MS - (now - oldest)) / 1000));
    throw new RateLimitError(
      `Trop de tentatives ${label}. Réessayez dans ${Math.ceil(retryAfterSec / 60)} minute(s).`,
      retryAfterSec
    );
  }
  attemptBuckets.set(bucketKey, recent);
}

function recordFailedAttempt(bucketKey: string): void {
  const now = Date.now();
  const recent = (attemptBuckets.get(bucketKey) || []).filter((ts) => now - ts < RATE_WINDOW_MS);
  recent.push(now);
  attemptBuckets.set(bucketKey, recent);
}

function clearFailedAttempts(bucketKey: string): void {
  attemptBuckets.delete(bucketKey);
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function hashInviteCode(code: string): string {
  const normalized = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return sha256Hex(`invite:v1:${normalized}`);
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

function computePasswordExpiresAt(issuedAtIso: string): string {
  const baseMs = Date.parse(issuedAtIso);
  const startMs = Number.isNaN(baseMs) ? Date.now() : baseMs;
  return new Date(startMs + PASSWORD_ROTATION_MS).toISOString();
}

function isPasswordExpired(expiresAt: string | null): boolean {
  if (!expiresAt) return false;
  const ts = Date.parse(expiresAt);
  return !Number.isNaN(ts) && ts <= Date.now();
}

function computeDaysUntilRotation(expiresAt: string | null): number | null {
  if (!expiresAt) return null;
  const ts = Date.parse(expiresAt);
  if (Number.isNaN(ts)) return null;
  const diffMs = ts - Date.now();
  if (diffMs <= 0) return 0;
  return Math.ceil(diffMs / (24 * 60 * 60 * 1000));
}

function validateNewPasswordPolicy(newPassword: string, entry?: WhitelistRecord): void {
  if (newPassword.length < 8) {
    throw new Error('Le nouveau mot de passe doit contenir au moins 8 caractères.');
  }
  if (!/[A-Za-z]/.test(newPassword) || !/[0-9]/.test(newPassword)) {
    throw new Error('Le nouveau mot de passe doit contenir au moins une lettre et un chiffre.');
  }
  if (entry) {
    if (entry.passwordSalt && entry.passwordHash) {
      if (verifyScryptPassword(newPassword, entry.passwordSalt, entry.passwordHash)) {
        throw new Error('Le nouveau mot de passe doit être différent de votre mot de passe actuel.');
      }
    }
    for (const prev of entry.passwordHistory) {
      if (verifyScryptPassword(newPassword, prev.salt, prev.hash)) {
        throw new Error(
          `Vous ne pouvez pas réutiliser l’un de vos ${PASSWORD_HISTORY_LIMIT} derniers mots de passe.`
        );
      }
    }
  }
}

function buildNextPasswordHistory(entry: WhitelistRecord): HashedRecoveryCode[] {
  const next: HashedRecoveryCode[] = [];
  if (entry.passwordSalt && entry.passwordHash) {
    next.push({ salt: entry.passwordSalt, hash: entry.passwordHash });
  }
  for (const prev of entry.passwordHistory) {
    if (next.length >= PASSWORD_HISTORY_LIMIT) break;
    next.push(prev);
  }
  return next;
}

function hashRecoveryCodesList(codes: string[]): HashedRecoveryCode[] {
  return codes.map((code) => hashPassword(normalizeRecoveryCode(code)));
}

function parseRecoveryCodes(json: string | null): HashedRecoveryCode[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is HashedRecoveryCode =>
        Boolean(item && typeof item.salt === 'string' && typeof item.hash === 'string')
    );
  } catch {
    return [];
  }
}

function consumeRecoveryCode(
  stored: HashedRecoveryCode[],
  rawInput: string
): { matched: boolean; remaining: HashedRecoveryCode[] } {
  const clean = normalizeRecoveryCode(rawInput);
  if (clean.length < 6) {
    return { matched: false, remaining: stored };
  }
  for (let i = 0; i < stored.length; i++) {
    if (verifyScryptPassword(clean, stored[i].salt, stored[i].hash)) {
      const remaining = [...stored.slice(0, i), ...stored.slice(i + 1)];
      return { matched: true, remaining };
    }
  }
  return { matched: false, remaining: stored };
}

function signScopedToken(payload: Record<string, unknown>): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SIGNING_KEY).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifyScopedToken<T extends { purpose?: string; exp?: number }>(
  token: string | undefined,
  expectedPurpose: string
): T | null {
  if (!token || !token.includes('.')) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', SIGNING_KEY).update(encoded).digest('base64url');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }
  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as T;
    if (payload.purpose !== expectedPurpose) return null;
    if (typeof payload.exp !== 'number' || payload.exp < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

function mapAccountRow(row: RawAccountRow): WhitelistRecord {
  const role: UserRole = row.role === 'admin' ? 'admin' : 'member';
  const accountStatus: AccountStatus =
    row.account_status === 'pending_enrollment' ? 'pending_enrollment' : 'active';
  const effectiveExpiresAt =
    accountStatus === 'pending_enrollment'
      ? null
      : row.password_expires_at || computePasswordExpiresAt(row.password_issued_at);
  return {
    email: normalizeEmail(row.email),
    role,
    passwordSalt: row.password_salt,
    passwordHash: row.password_hash,
    passwordIssuedAt: row.password_issued_at,
    passwordExpiresAt: effectiveExpiresAt,
    passwordVersion: Number(row.password_version || 1),
    createdAt: row.created_at,
    firstLoginAt: row.first_login_at ?? null,
    lastLoginAt: row.last_login_at ?? null,
    loginCount: Number(row.login_count || 0),
    totpSecretEnc: row.totp_secret_enc ?? null,
    totpEnabled: Boolean(row.totp_enabled),
    totpEnrolledAt: row.totp_enrolled_at ?? null,
    totpLastStep: Number(row.totp_last_step || 0),
    recoveryCodes: parseRecoveryCodes(row.recovery_codes_json),
    passwordHistory: parseRecoveryCodes(row.password_history_json),
    envPasswordHash: row.env_password_hash ?? null,
    inviteTokenHash: row.invite_token_hash ?? null,
    inviteExpiresAt: row.invite_expires_at ?? null,
    accountStatus,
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
      login_count,
      totp_secret_enc,
      totp_enabled,
      totp_enrolled_at,
      totp_last_step,
      recovery_codes_json,
      password_history_json,
      env_password_hash,
      invite_token_hash,
      invite_expires_at,
      account_status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(email) DO UPDATE SET
      role = excluded.role,
      password_salt = excluded.password_salt,
      password_hash = excluded.password_hash,
      password_issued_at = excluded.password_issued_at,
      password_expires_at = excluded.password_expires_at,
      password_version = excluded.password_version,
      first_login_at = COALESCE(auth_accounts.first_login_at, excluded.first_login_at),
      last_login_at = COALESCE(excluded.last_login_at, auth_accounts.last_login_at),
      login_count = MAX(auth_accounts.login_count, excluded.login_count),
      totp_secret_enc = excluded.totp_secret_enc,
      totp_enabled = excluded.totp_enabled,
      totp_enrolled_at = excluded.totp_enrolled_at,
      totp_last_step = excluded.totp_last_step,
      recovery_codes_json = excluded.recovery_codes_json,
      password_history_json = excluded.password_history_json,
      env_password_hash = excluded.env_password_hash,
      invite_token_hash = excluded.invite_token_hash,
      invite_expires_at = excluded.invite_expires_at,
      account_status = excluded.account_status`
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
    record.loginCount,
    record.totpSecretEnc,
    record.totpEnabled ? 1 : 0,
    record.totpEnrolledAt,
    record.totpLastStep,
    record.recoveryCodes.length > 0 ? JSON.stringify(record.recoveryCodes) : null,
    record.passwordHistory.length > 0 ? JSON.stringify(record.passwordHistory) : null,
    record.envPasswordHash,
    record.inviteTokenHash,
    record.inviteExpiresAt,
    record.accountStatus
  );
}

function syncSanitizedWhitelistSnapshot(entries: WhitelistRecord[]): void {
  const adminEntry = entries.find((entry) => entry.role === 'admin');
  if (!adminEntry) return;
  try {
    ensureAuthDir();
    // Never write password hashes or TOTP secrets to the JSON mirror; SQLite3 is the primary encrypted store
    const snapshot: StoredAuthStore = {
      adminEmail: adminEntry.email,
      entries: entries.map((e) => ({
        email: e.email,
        role: e.role,
        accountStatus: e.accountStatus,
        totpEnabled: e.totpEnabled,
        createdAt: e.createdAt,
      })),
    };
    fs.writeFileSync(STORE_FILE, JSON.stringify(snapshot, null, 2), { encoding: 'utf8', mode: 0o600 });
  } catch {
    // SQLite3 is the primary durable store
  }
}

function migrateLegacyFilesIfNeeded(): void {
  if (legacyMigrationChecked) return;
  legacyMigrationChecked = true;

  const db = getSqliteDb();
  const countRow = db.prepare(`SELECT COUNT(*) AS cnt FROM auth_accounts`).get() as { cnt: number };
  if (Number(countRow.cnt || 0) > 0) return;

  try {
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
          passwordExpiresAt: computePasswordExpiresAt(legacy.createdAt || nowIso),
          passwordVersion: 1,
          createdAt: legacy.createdAt || nowIso,
          firstLoginAt: null,
          lastLoginAt: null,
          loginCount: 0,
          totpSecretEnc: null,
          totpEnabled: false,
          totpEnrolledAt: null,
          totpLastStep: 0,
          recoveryCodes: [],
          passwordHistory: [],
          envPasswordHash: null,
          inviteTokenHash: null,
          inviteExpiresAt: null,
          accountStatus: 'active',
        });
      }
    }
  } catch {
    // Ignore malformed legacy JSON files
  }
}

const ACCOUNT_SELECT_COLUMNS = `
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
  login_count,
  totp_secret_enc,
  totp_enabled,
  totp_enrolled_at,
  totp_last_step,
  recovery_codes_json,
  password_history_json,
  env_password_hash,
  invite_token_hash,
  invite_expires_at,
  account_status
`;

function loadAllAccounts(): WhitelistRecord[] {
  migrateLegacyFilesIfNeeded();
  const db = getSqliteDb();
  const rows = db
    .prepare(
      `SELECT ${ACCOUNT_SELECT_COLUMNS}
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
    .prepare(`SELECT ${ACCOUNT_SELECT_COLUMNS} FROM auth_accounts WHERE email = ?`)
    .get(normalizeEmail(email)) as unknown as RawAccountRow | undefined;
  return row ? mapAccountRow(row) : null;
}

function findAdminAccount(): WhitelistRecord | null {
  migrateLegacyFilesIfNeeded();
  const db = getSqliteDb();
  const row = db
    .prepare(`SELECT ${ACCOUNT_SELECT_COLUMNS} FROM auth_accounts WHERE role = 'admin' LIMIT 1`)
    .get() as unknown as RawAccountRow | undefined;
  return row ? mapAccountRow(row) : null;
}

function toPublicEntry(entry: WhitelistRecord): PublicWhitelistEntry {
  const inviteExpired = Boolean(
    entry.accountStatus === 'pending_enrollment' &&
      entry.inviteExpiresAt &&
      Date.parse(entry.inviteExpiresAt) <= Date.now()
  );
  const passwordExpired =
    entry.accountStatus === 'active' && isPasswordExpired(entry.passwordExpiresAt);
  const daysUntilPasswordRotation =
    entry.accountStatus === 'active'
      ? computeDaysUntilRotation(entry.passwordExpiresAt)
      : null;
  return {
    email: entry.email,
    role: entry.role,
    accountStatus: entry.accountStatus,
    totpEnabled: entry.totpEnabled,
    totpEnrolledAt: entry.totpEnrolledAt,
    inviteExpiresAt: entry.inviteExpiresAt,
    inviteExpired,
    recoveryCodesRemaining: entry.recoveryCodes.length,
    lastLoginAt: entry.lastLoginAt,
    loginCount: entry.loginCount,
    passwordIssuedAt: entry.passwordIssuedAt,
    passwordExpiresAt: entry.passwordExpiresAt,
    passwordExpired,
    passwordRotationDays: PASSWORD_ROTATION_DAYS,
    daysUntilPasswordRotation,
    isExpired: passwordExpired,
    createdAt: entry.createdAt,
  };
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
  const envHash = sha256Hex(`env_admin_pw:v1:${envPassword}`);
  const db = getSqliteDb();

  if (!existingAdmin) {
    const { salt, hash } = hashPassword(envPassword);
    const adminEntry: WhitelistRecord = {
      email: targetEmail,
      role: 'admin',
      passwordSalt: salt,
      passwordHash: hash,
      passwordIssuedAt: nowIso,
      passwordExpiresAt: computePasswordExpiresAt(nowIso),
      passwordVersion: 1,
      createdAt: nowIso,
      firstLoginAt: null,
      lastLoginAt: null,
      loginCount: 0,
      totpSecretEnc: null,
      totpEnabled: false,
      totpEnrolledAt: null,
      totpLastStep: 0,
      recoveryCodes: [],
      passwordHistory: [],
      envPasswordHash: envHash,
      inviteTokenHash: null,
      inviteExpiresAt: null,
      accountStatus: 'active',
    };
    upsertAccountInSqlite(adminEntry);
    syncSanitizedWhitelistSnapshot(loadAllAccounts());
    return { synced: true, source: 'env' };
  }

  // Only apply .env password if .env itself changed relative to the last synced .env hash
  // (preserves in-app monthly rotated admin passwords across container restarts!)
  const emailChanged = existingAdmin.email !== targetEmail;
  const envPasswordChanged = existingAdmin.envPasswordHash !== envHash;
  const currentPasswordMatchesEnv = verifyScryptPassword(
    envPassword,
    existingAdmin.passwordSalt,
    existingAdmin.passwordHash
  );

  if (emailChanged || (envPasswordChanged && !currentPasswordMatchesEnv)) {
    const applyNewPassword = envPasswordChanged && !currentPasswordMatchesEnv;
    const { salt, hash } = applyNewPassword
      ? hashPassword(envPassword)
      : { salt: existingAdmin.passwordSalt, hash: existingAdmin.passwordHash };
    const nextVersion = existingAdmin.passwordVersion + 1;
    const nextIssuedAt = applyNewPassword ? nowIso : existingAdmin.passwordIssuedAt;
    const nextExpiresAt = applyNewPassword
      ? computePasswordExpiresAt(nowIso)
      : existingAdmin.passwordExpiresAt || computePasswordExpiresAt(existingAdmin.passwordIssuedAt);
    const nextHistory = applyNewPassword
      ? buildNextPasswordHistory(existingAdmin)
      : existingAdmin.passwordHistory;

    if (emailChanged) {
      db.prepare(`DELETE FROM auth_accounts WHERE role = 'admin'`).run();
      upsertAccountInSqlite({
        ...existingAdmin,
        email: targetEmail,
        passwordSalt: salt,
        passwordHash: hash,
        passwordIssuedAt: nextIssuedAt,
        passwordExpiresAt: nextExpiresAt,
        passwordVersion: nextVersion,
        passwordHistory: nextHistory,
        envPasswordHash: envHash,
      });
    } else {
      db.prepare(
        `UPDATE auth_accounts
         SET password_salt = ?,
             password_hash = ?,
             password_issued_at = ?,
             password_expires_at = ?,
             password_version = ?,
             password_history_json = ?,
             env_password_hash = ?
         WHERE email = ? AND role = 'admin'`
      ).run(
        salt,
        hash,
        nextIssuedAt,
        nextExpiresAt,
        nextVersion,
        nextHistory.length > 0 ? JSON.stringify(nextHistory) : null,
        envHash,
        existingAdmin.email
      );
    }
    syncSanitizedWhitelistSnapshot(loadAllAccounts());
  } else if (existingAdmin.envPasswordHash !== envHash) {
    db.prepare(
      `UPDATE auth_accounts
       SET env_password_hash = ?,
           password_expires_at = COALESCE(password_expires_at, ?)
       WHERE email = ? AND role = 'admin'`
    ).run(envHash, computePasswordExpiresAt(existingAdmin.passwordIssuedAt), existingAdmin.email);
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
  const daysRemaining = computeDaysUntilRotation(entry.passwordExpiresAt);
  return {
    sessionId: payload.sid,
    email: entry.email,
    role: entry.role,
    issuedAt: new Date(payload.iat).toISOString(),
    expiresAt: new Date(payload.exp).toISOString(),
    passwordExpiresAt: entry.passwordExpiresAt,
    passwordRotationDays: PASSWORD_ROTATION_DAYS,
    daysUntilPasswordRotation: daysRemaining,
    passwordRotationDueSoon: daysRemaining !== null && daysRemaining <= 5,
    passwordVersion: entry.passwordVersion,
    twoFactorEnabled: entry.totpEnabled,
    twoFactorEnrolledAt: entry.totpEnrolledAt,
    storageMode: 'http_only_cookie_hmac_sha256',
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
  const exp = now + SESSION_TTL_MS;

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
    sha256Hex(nonce),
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
  | 'account_pending_enrollment'
  | 'password_expired'
  | 'password_version_mismatch'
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

    const db = getSqliteDb();
    const sessionRow = db
      .prepare(`SELECT session_id, issued_at, expires_at, revoked_at FROM auth_sessions WHERE nonce_hash = ? LIMIT 1`)
      .get(sha256Hex(payload.nonce)) as unknown as RawSessionRow | undefined;
    if (sessionRow?.revoked_at) {
      revokedNonces.add(payload.nonce);
      return { session: null, reason: 'revoked' };
    }

    const entry = findAccountByEmail(payload.email);
    if (!entry) return { session: null, reason: 'account_missing' };
    if (entry.accountStatus === 'pending_enrollment') {
      return { session: null, reason: 'account_pending_enrollment' };
    }
    if (isPasswordExpired(entry.passwordExpiresAt)) {
      return { session: null, reason: 'password_expired' };
    }
    if (entry.passwordVersion !== payload.pv) return { session: null, reason: 'password_version_mismatch' };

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
        sha256Hex(payload.nonce)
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
  passwordExpiresAt: string;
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
  const expiresAt = computePasswordExpiresAt(nowIso);
  const { salt, hash } = hashPassword(password);
  const adminEntry: WhitelistRecord = {
    email: cleanEmail,
    role: 'admin',
    passwordSalt: salt,
    passwordHash: hash,
    passwordIssuedAt: nowIso,
    passwordExpiresAt: expiresAt,
    passwordVersion: 1,
    createdAt: nowIso,
    firstLoginAt: nowIso,
    lastLoginAt: nowIso,
    loginCount: 1,
    totpSecretEnc: null,
    totpEnabled: false,
    totpEnrolledAt: null,
    totpLastStep: 0,
    recoveryCodes: [],
    passwordHistory: [],
    envPasswordHash: null,
    inviteTokenHash: null,
    inviteExpiresAt: null,
    accountStatus: 'active',
  };

  upsertAccountInSqlite(adminEntry);
  syncSanitizedWhitelistSnapshot(loadAllAccounts());

  const { token, sessionInfo } = signAndPersistSession(adminEntry, true);
  return {
    email: adminEntry.email,
    role: adminEntry.role,
    token,
    passwordExpiresAt: expiresAt,
    session: sessionInfo,
  };
}

export type LoginResult =
  | {
      kind: 'authenticated';
      email: string;
      role: UserRole;
      token: string;
      passwordExpiresAt: string | null;
      session: PublicSessionInfo;
    }
  | {
      kind: 'requires_2fa';
      email: string;
      role: UserRole;
      challengeToken: string;
      recoveryCodesRemaining: number;
    }
  | {
      kind: 'requires_2fa_setup';
      email: string;
      role: UserRole;
      enrollmentToken: string;
      manualSecret: string;
      otpAuthUri: string;
      qrCodeDataUrl: string;
    }
  | {
      kind: 'requires_password_rotation';
      email: string;
      role: UserRole;
      rotationToken: string;
      passwordExpiredAt: string | null;
      rotationDays: number;
    };

function issuePasswordRotationToken(entry: WhitelistRecord): string {
  return signScopedToken({
    purpose: 'password_rotation',
    email: entry.email,
    role: entry.role,
    pv: entry.passwordVersion,
    exp: Date.now() + PASSWORD_ROTATION_TOKEN_TTL_MS,
  });
}

export async function loginWithWhitelist(email: string, password: string): Promise<LoginResult> {
  const cleanEmail = normalizeEmail(email);
  const rateKey = `login:${cleanEmail}`;
  checkRateLimit(rateKey, 8, 'de connexion');

  const envAdminPass = getEnvAdminPassword();
  let entry = findAccountByEmail(cleanEmail);

  // First connection bootstrap when ADMIN_PASSWORD/admin_password is supplied via .env
  if (!entry && !findAdminAccount() && cleanEmail === getConfiguredAdminEmail() && envAdminPass) {
    const providedBuf = Buffer.from(password, 'utf8');
    const expectedBuf = Buffer.from(envAdminPass, 'utf8');
    if (providedBuf.length === expectedBuf.length && crypto.timingSafeEqual(providedBuf, expectedBuf)) {
      clearFailedAttempts(rateKey);
      const setup = setupAdminAccount(cleanEmail, password);
      return { kind: 'authenticated', ...setup };
    }
  }

  if (!findAdminAccount()) {
    throw new Error('Aucun compte administrateur configuré.');
  }

  if (!entry) {
    recordFailedAttempt(rateKey);
    throw new Error('Identifiants invalides ou compte non autorisé.');
  }

  if (entry.accountStatus === 'pending_enrollment') {
    throw new Error(
      'Ce compte attend son activation 2FA. Cliquez sur « Activer mon compte 2FA » avec le code d’invitation fourni par l’administrateur.'
    );
  }

  const passwordValid = verifyScryptPassword(password, entry.passwordSalt, entry.passwordHash);
  if (!passwordValid) {
    recordFailedAttempt(rateKey);
    throw new Error('Identifiants invalides ou compte non autorisé.');
  }

  clearFailedAttempts(rateKey);

  // If 2FA is active, issue a short-lived signed 2FA challenge instead of a session token
  if (entry.totpEnabled && entry.totpSecretEnc) {
    const challengeId = `chl_${crypto.randomBytes(8).toString('hex')}`;
    const challengeToken = signScopedToken({
      purpose: '2fa_login',
      cid: challengeId,
      email: entry.email,
      role: entry.role,
      pv: entry.passwordVersion,
      exp: Date.now() + CHALLENGE_TTL_MS,
    });
    return {
      kind: 'requires_2fa',
      email: entry.email,
      role: entry.role,
      challengeToken,
      recoveryCodesRemaining: entry.recoveryCodes.length,
    };
  }

  // Legacy active member without 2FA yet: seamlessly guide them through mandatory TOTP enrollment
  if (entry.role === 'member' && !entry.totpEnabled) {
    const secret = generateTotpSecret();
    const otpAuthUri = buildOtpAuthUri({
      issuer: TOTP_ISSUER,
      accountName: entry.email,
      secret,
    });
    const qrCodeDataUrl = await generateQrCodeDataUrl(otpAuthUri);
    const enrollmentToken = signScopedToken({
      purpose: '2fa_member_enroll',
      email: entry.email,
      pv: entry.passwordVersion,
      secEnc: encryptTotpSecret(secret, SIGNING_KEY),
      exp: Date.now() + ENROLLMENT_TTL_MS,
    });
    return {
      kind: 'requires_2fa_setup',
      email: entry.email,
      role: entry.role,
      enrollmentToken,
      manualSecret: formatBase32ForDisplay(secret),
      otpAuthUri,
      qrCodeDataUrl,
    };
  }

  // Monthly password rotation enforcement for accounts completing login without 2FA
  if (isPasswordExpired(entry.passwordExpiresAt)) {
    return {
      kind: 'requires_password_rotation',
      email: entry.email,
      role: entry.role,
      rotationToken: issuePasswordRotationToken(entry),
      passwordExpiredAt: entry.passwordExpiresAt,
      rotationDays: PASSWORD_ROTATION_DAYS,
    };
  }

  // Admin account without 2FA enabled yet -> complete login directly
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

  const { token, sessionInfo } = signAndPersistSession(entry, isFirstLogin);
  return {
    kind: 'authenticated',
    email: entry.email,
    role: entry.role,
    token,
    passwordExpiresAt: entry.passwordExpiresAt,
    session: sessionInfo,
  };
}

export type VerifyTwoFactorResult =
  | {
      kind: 'authenticated';
      email: string;
      role: UserRole;
      token: string;
      passwordExpiresAt: string | null;
      session: PublicSessionInfo;
      usedRecoveryCode: boolean;
      recoveryCodesRemaining: number;
    }
  | {
      kind: 'requires_password_rotation';
      email: string;
      role: UserRole;
      rotationToken: string;
      passwordExpiredAt: string | null;
      rotationDays: number;
      usedRecoveryCode: boolean;
      recoveryCodesRemaining: number;
    };

export function verifyTwoFactorLogin(params: {
  challengeToken: string;
  code: string;
  useRecoveryCode?: boolean;
}): VerifyTwoFactorResult {
  const challenge = verifyScopedToken<{
    purpose: string;
    cid: string;
    email: string;
    role: UserRole;
    pv: number;
    exp: number;
  }>(params.challengeToken, '2fa_login');

  if (!challenge) {
    throw new Error('Défi 2FA expiré ou invalide. Veuillez ressaisir votre mot de passe.');
  }

  const rateKey = `2fa:${challenge.email}`;
  checkRateLimit(rateKey, 5, 'de code 2FA');

  const entry = findAccountByEmail(challenge.email);
  if (!entry || entry.accountStatus !== 'active' || entry.passwordVersion !== challenge.pv) {
    throw new Error('Compte introuvable ou modifié. Veuillez vous reconnecter.');
  }
  if (!entry.totpEnabled || !entry.totpSecretEnc) {
    throw new Error('La double authentification 2FA n’est pas active sur ce compte.');
  }

  const db = getSqliteDb();
  let usedRecoveryCode = false;
  let nextRecoveryCodes = entry.recoveryCodes;
  let nextLastStep = entry.totpLastStep;

  if (params.useRecoveryCode) {
    const check = consumeRecoveryCode(entry.recoveryCodes, params.code);
    if (!check.matched) {
      recordFailedAttempt(rateKey);
      throw new Error('Code de récupération 2FA invalide ou déjà utilisé.');
    }
    usedRecoveryCode = true;
    nextRecoveryCodes = check.remaining;
  } else {
    const secret = decryptTotpSecret(entry.totpSecretEnc, SIGNING_KEY);
    const verification = verifyTotpCode(secret, params.code, entry.totpLastStep, 1);
    if (!verification.valid || typeof verification.step !== 'number') {
      recordFailedAttempt(rateKey);
      if (verification.replayed) {
        throw new Error('Ce code 2FA a déjà été utilisé. Attendez le prochain code à 6 chiffres.');
      }
      throw new Error('Code 2FA à 6 chiffres invalide. Vérifiez l’heure de votre appareil.');
    }
    nextLastStep = verification.step;
  }

  clearFailedAttempts(rateKey);

  // If password is due for monthly rotation, persist TOTP replay step / recovery code consumption and require rotation before issuing session
  if (isPasswordExpired(entry.passwordExpiresAt)) {
    db.prepare(
      `UPDATE auth_accounts
       SET totp_last_step = ?,
           recovery_codes_json = ?
       WHERE email = ?`
    ).run(
      nextLastStep,
      nextRecoveryCodes.length > 0 ? JSON.stringify(nextRecoveryCodes) : null,
      entry.email
    );
    return {
      kind: 'requires_password_rotation',
      email: entry.email,
      role: entry.role,
      rotationToken: issuePasswordRotationToken(entry),
      passwordExpiredAt: entry.passwordExpiresAt,
      rotationDays: PASSWORD_ROTATION_DAYS,
      usedRecoveryCode,
      recoveryCodesRemaining: nextRecoveryCodes.length,
    };
  }

  const nowIso = new Date().toISOString();
  const isFirstLogin = !entry.firstLoginAt || entry.loginCount === 0;
  const nextFirstLoginAt = entry.firstLoginAt || nowIso;
  const nextLoginCount = entry.loginCount + 1;

  db.prepare(
    `UPDATE auth_accounts
     SET first_login_at = COALESCE(first_login_at, ?),
         last_login_at = ?,
         login_count = login_count + 1,
         totp_last_step = ?,
         recovery_codes_json = ?
     WHERE email = ?`
  ).run(
    nextFirstLoginAt,
    nowIso,
    nextLastStep,
    nextRecoveryCodes.length > 0 ? JSON.stringify(nextRecoveryCodes) : null,
    entry.email
  );

  const updatedEntry: WhitelistRecord = {
    ...entry,
    firstLoginAt: nextFirstLoginAt,
    lastLoginAt: nowIso,
    loginCount: nextLoginCount,
    totpLastStep: nextLastStep,
    recoveryCodes: nextRecoveryCodes,
  };

  const { token, sessionInfo } = signAndPersistSession(updatedEntry, isFirstLogin);
  return {
    kind: 'authenticated',
    email: updatedEntry.email,
    role: updatedEntry.role,
    token,
    passwordExpiresAt: updatedEntry.passwordExpiresAt,
    session: sessionInfo,
    usedRecoveryCode,
    recoveryCodesRemaining: nextRecoveryCodes.length,
  };
}

export function rotatePasswordWithToken(params: {
  rotationToken: string;
  newPassword: string;
}): {
  email: string;
  role: UserRole;
  token: string;
  passwordExpiresAt: string;
  session: PublicSessionInfo;
} {
  const payload = verifyScopedToken<{
    purpose: string;
    email: string;
    role: UserRole;
    pv: number;
    exp: number;
  }>(params.rotationToken, 'password_rotation');

  if (!payload) {
    throw new Error('Jeton de rotation expiré ou invalide. Veuillez vous reconnecter.');
  }

  const rateKey = `rotate:${payload.email}`;
  checkRateLimit(rateKey, 6, 'de rotation de mot de passe');

  const entry = findAccountByEmail(payload.email);
  if (!entry || entry.accountStatus !== 'active' || entry.passwordVersion !== payload.pv) {
    throw new Error('Compte introuvable ou déjà mis à jour. Veuillez vous reconnecter.');
  }

  try {
    validateNewPasswordPolicy(params.newPassword, entry);
  } catch (err) {
    recordFailedAttempt(rateKey);
    throw err;
  }

  clearFailedAttempts(rateKey);

  const nowIso = new Date().toISOString();
  const nextExpiresAt = computePasswordExpiresAt(nowIso);
  const { salt, hash } = hashPassword(params.newPassword);
  const nextHistory = buildNextPasswordHistory(entry);
  const nextVersion = entry.passwordVersion + 1;
  const isFirstLogin = !entry.firstLoginAt || entry.loginCount === 0;
  const nextFirstLoginAt = entry.firstLoginAt || nowIso;
  const nextLoginCount = entry.loginCount + 1;

  const db = getSqliteDb();
  db.prepare(
    `UPDATE auth_accounts
     SET password_salt = ?,
         password_hash = ?,
         password_issued_at = ?,
         password_expires_at = ?,
         password_version = ?,
         password_history_json = ?,
         first_login_at = COALESCE(first_login_at, ?),
         last_login_at = ?,
         login_count = login_count + 1
     WHERE email = ?`
  ).run(
    salt,
    hash,
    nowIso,
    nextExpiresAt,
    nextVersion,
    nextHistory.length > 0 ? JSON.stringify(nextHistory) : null,
    nextFirstLoginAt,
    nowIso,
    entry.email
  );
  // Revoke all previous sessions for this user on password rotation
  db.prepare(`UPDATE auth_sessions SET revoked_at = COALESCE(revoked_at, ?) WHERE email = ?`).run(
    nowIso,
    entry.email
  );

  const updatedEntry: WhitelistRecord = {
    ...entry,
    passwordSalt: salt,
    passwordHash: hash,
    passwordIssuedAt: nowIso,
    passwordExpiresAt: nextExpiresAt,
    passwordVersion: nextVersion,
    passwordHistory: nextHistory,
    firstLoginAt: nextFirstLoginAt,
    lastLoginAt: nowIso,
    loginCount: nextLoginCount,
  };

  syncSanitizedWhitelistSnapshot(loadAllAccounts());
  const { token, sessionInfo } = signAndPersistSession(updatedEntry, isFirstLogin);
  return {
    email: updatedEntry.email,
    role: updatedEntry.role,
    token,
    passwordExpiresAt: nextExpiresAt,
    session: sessionInfo,
  };
}

export function rotateOwnPassword(params: {
  email: string;
  currentPassword: string;
  newPassword: string;
}): {
  email: string;
  role: UserRole;
  token: string;
  passwordExpiresAt: string;
  session: PublicSessionInfo;
} {
  const cleanEmail = normalizeEmail(params.email);
  const rateKey = `rotate_own:${cleanEmail}`;
  checkRateLimit(rateKey, 6, 'de changement de mot de passe');

  const entry = findAccountByEmail(cleanEmail);
  if (!entry || entry.accountStatus !== 'active') {
    throw new Error('Compte introuvable.');
  }

  if (!verifyScryptPassword(params.currentPassword, entry.passwordSalt, entry.passwordHash)) {
    recordFailedAttempt(rateKey);
    throw new Error('Mot de passe actuel incorrect.');
  }

  try {
    validateNewPasswordPolicy(params.newPassword, entry);
  } catch (err) {
    recordFailedAttempt(rateKey);
    throw err;
  }

  clearFailedAttempts(rateKey);

  const nowIso = new Date().toISOString();
  const nextExpiresAt = computePasswordExpiresAt(nowIso);
  const { salt, hash } = hashPassword(params.newPassword);
  const nextHistory = buildNextPasswordHistory(entry);
  const nextVersion = entry.passwordVersion + 1;

  const db = getSqliteDb();
  db.prepare(
    `UPDATE auth_accounts
     SET password_salt = ?,
         password_hash = ?,
         password_issued_at = ?,
         password_expires_at = ?,
         password_version = ?,
         password_history_json = ?
     WHERE email = ?`
  ).run(
    salt,
    hash,
    nowIso,
    nextExpiresAt,
    nextVersion,
    nextHistory.length > 0 ? JSON.stringify(nextHistory) : null,
    entry.email
  );
  db.prepare(`UPDATE auth_sessions SET revoked_at = COALESCE(revoked_at, ?) WHERE email = ?`).run(
    nowIso,
    entry.email
  );

  const updatedEntry: WhitelistRecord = {
    ...entry,
    passwordSalt: salt,
    passwordHash: hash,
    passwordIssuedAt: nowIso,
    passwordExpiresAt: nextExpiresAt,
    passwordVersion: nextVersion,
    passwordHistory: nextHistory,
  };

  syncSanitizedWhitelistSnapshot(loadAllAccounts());
  const { token, sessionInfo } = signAndPersistSession(updatedEntry, false);
  return {
    email: updatedEntry.email,
    role: updatedEntry.role,
    token,
    passwordExpiresAt: nextExpiresAt,
    session: sessionInfo,
  };
}

export function forceMemberPasswordRotation(email: string): {
  entry: PublicWhitelistEntry;
  entries: PublicWhitelistEntry[];
} {
  const cleanEmail = normalizeEmail(email);
  const entry = findAccountByEmail(cleanEmail);
  if (!entry) {
    throw new Error(`Utilisateur introuvable : ${cleanEmail}`);
  }
  if (entry.accountStatus !== 'active') {
    throw new Error('Cet utilisateur n’a pas encore activé son compte 2FA.');
  }

  const nowIso = new Date(Date.now() - 1000).toISOString();
  const db = getSqliteDb();
  db.prepare(
    `UPDATE auth_accounts
     SET password_expires_at = ?
     WHERE email = ?`
  ).run(nowIso, cleanEmail);
  db.prepare(`UPDATE auth_sessions SET revoked_at = COALESCE(revoked_at, ?) WHERE email = ?`).run(
    new Date().toISOString(),
    cleanEmail
  );

  const refreshed = findAccountByEmail(cleanEmail)!;
  return {
    entry: toPublicEntry(refreshed),
    entries: listWhitelistEntries(),
  };
}

export function inviteWhitelistMember(params: {
  email: string;
}): {
  entry: PublicWhitelistEntry;
  inviteCode: string;
  inviteExpiresAt: string;
} {
  if (!findAdminAccount()) {
    throw new Error('Compte administrateur non initialisé.');
  }

  const cleanEmail = normalizeEmail(params.email);
  if (!isValidEmail(cleanEmail)) {
    throw new Error('Adresse e-mail invalide.');
  }

  const existing = findAccountByEmail(cleanEmail);
  if (cleanEmail === getConfiguredAdminEmail() || existing?.role === 'admin') {
    throw new Error('Le compte administrateur principal se gère depuis sa propre ligne dans la liste.');
  }

  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const inviteExpiresAt = new Date(now + INVITE_VALIDITY_MS).toISOString();
  const inviteCode = generateInviteCode();
  const inviteTokenHash = hashInviteCode(inviteCode);

  const updated: WhitelistRecord = existing
    ? {
        ...existing,
        passwordSalt: '',
        passwordHash: '',
        passwordIssuedAt: nowIso,
        passwordExpiresAt: null,
        passwordVersion: existing.passwordVersion + 1,
        totpSecretEnc: null,
        totpEnabled: false,
        totpEnrolledAt: null,
        totpLastStep: 0,
        recoveryCodes: [],
        passwordHistory: buildNextPasswordHistory(existing),
        envPasswordHash: null,
        inviteTokenHash,
        inviteExpiresAt,
        accountStatus: 'pending_enrollment',
      }
    : {
        email: cleanEmail,
        role: 'member',
        passwordSalt: '',
        passwordHash: '',
        passwordIssuedAt: nowIso,
        passwordExpiresAt: null,
        passwordVersion: 1,
        createdAt: nowIso,
        firstLoginAt: null,
        lastLoginAt: null,
        loginCount: 0,
        totpSecretEnc: null,
        totpEnabled: false,
        totpEnrolledAt: null,
        totpLastStep: 0,
        recoveryCodes: [],
        passwordHistory: [],
        envPasswordHash: null,
        inviteTokenHash,
        inviteExpiresAt,
        accountStatus: 'pending_enrollment',
      };

  const db = getSqliteDb();
  upsertAccountInSqlite(updated);
  // Revoke any prior sessions for this member
  db.prepare(`UPDATE auth_sessions SET revoked_at = COALESCE(revoked_at, ?) WHERE email = ?`).run(
    nowIso,
    cleanEmail
  );
  syncSanitizedWhitelistSnapshot(loadAllAccounts());

  return {
    entry: toPublicEntry(updated),
    inviteCode,
    inviteExpiresAt,
  };
}

export function resetMemberTwoFactor(email: string): {
  entry: PublicWhitelistEntry;
  inviteCode: string;
  inviteExpiresAt: string;
} {
  const cleanEmail = normalizeEmail(email);
  const existing = findAccountByEmail(cleanEmail);
  if (!existing) {
    throw new Error(`Utilisateur introuvable dans la liste blanche : ${cleanEmail}`);
  }
  if (existing.role === 'admin') {
    throw new Error('Utilisez la configuration 2FA administrateur pour gérer votre propre 2FA.');
  }
  return inviteWhitelistMember({ email: cleanEmail });
}

export async function startMemberEnrollment(params: {
  email: string;
  inviteCode: string;
  password: string;
}): Promise<{
  enrollmentToken: string;
  email: string;
  manualSecret: string;
  otpAuthUri: string;
  qrCodeDataUrl: string;
}> {
  const cleanEmail = normalizeEmail(params.email);
  const rateKey = `enroll:${cleanEmail}`;
  checkRateLimit(rateKey, 8, 'd’activation 2FA');

  if (!isValidEmail(cleanEmail)) {
    throw new Error('Adresse e-mail invalide.');
  }

  const entry = findAccountByEmail(cleanEmail);
  if (!entry || entry.role !== 'member' || entry.accountStatus !== 'pending_enrollment') {
    recordFailedAttempt(rateKey);
    throw new Error('Aucune invitation d’activation 2FA en attente pour cette adresse e-mail.');
  }
  validateNewPasswordPolicy(params.password, entry);
  if (!entry.inviteTokenHash) {
    throw new Error('Code d’invitation absent. Demandez une nouvelle invitation à l’administrateur.');
  }
  if (entry.inviteExpiresAt && Date.parse(entry.inviteExpiresAt) <= Date.now()) {
    throw new Error('Ce code d’invitation a expiré. Demandez une nouvelle invitation à l’administrateur.');
  }

  const providedHash = Buffer.from(hashInviteCode(params.inviteCode), 'utf8');
  const expectedHash = Buffer.from(entry.inviteTokenHash, 'utf8');
  if (providedHash.length !== expectedHash.length || !crypto.timingSafeEqual(providedHash, expectedHash)) {
    recordFailedAttempt(rateKey);
    throw new Error('Code d’invitation invalide.');
  }

  clearFailedAttempts(rateKey);

  // Hash the user's self-chosen password and generate a fresh TOTP secret (encrypted inside enrollmentToken until confirmed)
  const { salt, hash } = hashPassword(params.password);
  const secret = generateTotpSecret();
  const otpAuthUri = buildOtpAuthUri({
    issuer: TOTP_ISSUER,
    accountName: entry.email,
    secret,
  });
  const qrCodeDataUrl = await generateQrCodeDataUrl(otpAuthUri);

  const enrollmentToken = signScopedToken({
    purpose: '2fa_member_enroll',
    email: entry.email,
    pv: entry.passwordVersion,
    pSalt: salt,
    pHash: hash,
    secEnc: encryptTotpSecret(secret, SIGNING_KEY),
    exp: Date.now() + ENROLLMENT_TTL_MS,
  });

  return {
    enrollmentToken,
    email: entry.email,
    manualSecret: formatBase32ForDisplay(secret),
    otpAuthUri,
    qrCodeDataUrl,
  };
}

export function confirmMemberEnrollment(params: {
  enrollmentToken: string;
  code: string;
}): {
  email: string;
  role: UserRole;
  token: string;
  passwordExpiresAt: string;
  session: PublicSessionInfo;
  recoveryCodes: string[];
} {
  const payload = verifyScopedToken<{
    purpose: string;
    email: string;
    pv: number;
    pSalt?: string;
    pHash?: string;
    secEnc: string;
    exp: number;
  }>(params.enrollmentToken, '2fa_member_enroll');

  if (!payload || !payload.secEnc) {
    throw new Error('Session d’activation 2FA expirée. Recommencez l’étape 1.');
  }

  const rateKey = `enroll_confirm:${payload.email}`;
  checkRateLimit(rateKey, 6, 'de confirmation 2FA');

  const entry = findAccountByEmail(payload.email);
  if (!entry || entry.role !== 'member' || entry.passwordVersion !== payload.pv) {
    throw new Error('Invitation introuvable ou remplacée par l’administrateur.');
  }

  const secret = decryptTotpSecret(payload.secEnc, SIGNING_KEY);
  const verification = verifyTotpCode(secret, params.code, 0, 1);
  if (!verification.valid || typeof verification.step !== 'number') {
    recordFailedAttempt(rateKey);
    throw new Error('Code 2FA à 6 chiffres incorrect. Scannez le QR code puis saisissez le code affiché.');
  }

  clearFailedAttempts(rateKey);

  const nowIso = new Date().toISOString();
  const nextExpiresAt = computePasswordExpiresAt(nowIso);
  const recoveryCodesPlain = generateRecoveryCodes(6);
  const recoveryCodesHashed = hashRecoveryCodesList(recoveryCodesPlain);

  const nextSalt = payload.pSalt || entry.passwordSalt;
  const nextHash = payload.pHash || entry.passwordHash;
  if (!nextSalt || !nextHash) {
    throw new Error('Mot de passe personnel requis pour finaliser l’activation 2FA.');
  }

  const activated: WhitelistRecord = {
    ...entry,
    passwordSalt: nextSalt,
    passwordHash: nextHash,
    passwordIssuedAt: nowIso,
    passwordExpiresAt: nextExpiresAt,
    passwordVersion: entry.passwordVersion + 1,
    firstLoginAt: entry.firstLoginAt || nowIso,
    lastLoginAt: nowIso,
    loginCount: entry.loginCount + 1,
    totpSecretEnc: payload.secEnc,
    totpEnabled: true,
    totpEnrolledAt: nowIso,
    totpLastStep: verification.step,
    recoveryCodes: recoveryCodesHashed,
    inviteTokenHash: null,
    inviteExpiresAt: null,
    accountStatus: 'active',
  };

  upsertAccountInSqlite(activated);
  syncSanitizedWhitelistSnapshot(loadAllAccounts());

  const { token, sessionInfo } = signAndPersistSession(activated, true);
  return {
    email: activated.email,
    role: activated.role,
    token,
    passwordExpiresAt: nextExpiresAt,
    session: sessionInfo,
    recoveryCodes: recoveryCodesPlain,
  };
}

export async function startAdminTwoFactorEnrollment(adminEmail: string): Promise<{
  setupToken: string;
  email: string;
  manualSecret: string;
  otpAuthUri: string;
  qrCodeDataUrl: string;
}> {
  const admin = findAdminAccount();
  if (!admin || admin.email !== normalizeEmail(adminEmail)) {
    throw new Error('Compte administrateur introuvable.');
  }

  const secret = generateTotpSecret();
  const otpAuthUri = buildOtpAuthUri({
    issuer: TOTP_ISSUER,
    accountName: admin.email,
    secret,
  });
  const qrCodeDataUrl = await generateQrCodeDataUrl(otpAuthUri);
  const setupToken = signScopedToken({
    purpose: '2fa_admin_setup',
    email: admin.email,
    pv: admin.passwordVersion,
    secEnc: encryptTotpSecret(secret, SIGNING_KEY),
    exp: Date.now() + ENROLLMENT_TTL_MS,
  });

  return {
    setupToken,
    email: admin.email,
    manualSecret: formatBase32ForDisplay(secret),
    otpAuthUri,
    qrCodeDataUrl,
  };
}

export function confirmAdminTwoFactorEnrollment(params: {
  adminEmail: string;
  setupToken: string;
  code: string;
}): {
  entries: PublicWhitelistEntry[];
  recoveryCodes: string[];
} {
  const payload = verifyScopedToken<{
    purpose: string;
    email: string;
    pv: number;
    secEnc: string;
    exp: number;
  }>(params.setupToken, '2fa_admin_setup');

  if (!payload || payload.email !== normalizeEmail(params.adminEmail)) {
    throw new Error('Jeton de configuration 2FA expiré ou invalide.');
  }

  const admin = findAdminAccount();
  if (!admin || admin.email !== payload.email || admin.passwordVersion !== payload.pv) {
    throw new Error('Compte administrateur modifié. Relancez la configuration 2FA.');
  }

  const secret = decryptTotpSecret(payload.secEnc, SIGNING_KEY);
  const verification = verifyTotpCode(secret, params.code, 0, 1);
  if (!verification.valid || typeof verification.step !== 'number') {
    throw new Error('Code 2FA à 6 chiffres invalide. Vérifiez l’application d’authentification.');
  }

  const nowIso = new Date().toISOString();
  const recoveryCodesPlain = generateRecoveryCodes(6);
  const recoveryCodesHashed = hashRecoveryCodesList(recoveryCodesPlain);

  const db = getSqliteDb();
  db.prepare(
    `UPDATE auth_accounts
     SET totp_secret_enc = ?,
         totp_enabled = 1,
         totp_enrolled_at = ?,
         totp_last_step = ?,
         recovery_codes_json = ?
     WHERE email = ? AND role = 'admin'`
  ).run(
    payload.secEnc,
    nowIso,
    verification.step,
    JSON.stringify(recoveryCodesHashed),
    admin.email
  );
  syncSanitizedWhitelistSnapshot(loadAllAccounts());

  return {
    entries: listWhitelistEntries(),
    recoveryCodes: recoveryCodesPlain,
  };
}

export function disableAdminTwoFactor(params: {
  adminEmail: string;
  password: string;
  code: string;
  useRecoveryCode?: boolean;
}): { entries: PublicWhitelistEntry[] } {
  const admin = findAdminAccount();
  if (!admin || admin.email !== normalizeEmail(params.adminEmail)) {
    throw new Error('Compte administrateur introuvable.');
  }
  if (!verifyScryptPassword(params.password, admin.passwordSalt, admin.passwordHash)) {
    throw new Error('Mot de passe administrateur incorrect.');
  }
  if (admin.totpEnabled && admin.totpSecretEnc) {
    if (params.useRecoveryCode) {
      const check = consumeRecoveryCode(admin.recoveryCodes, params.code);
      if (!check.matched) {
        throw new Error('Code de récupération invalide.');
      }
    } else {
      const secret = decryptTotpSecret(admin.totpSecretEnc, SIGNING_KEY);
      const verification = verifyTotpCode(secret, params.code, admin.totpLastStep, 1);
      if (!verification.valid) {
        throw new Error('Code 2FA à 6 chiffres invalide.');
      }
    }
  }

  const db = getSqliteDb();
  db.prepare(
    `UPDATE auth_accounts
     SET totp_secret_enc = NULL,
         totp_enabled = 0,
         totp_enrolled_at = NULL,
         totp_last_step = 0,
         recovery_codes_json = NULL
     WHERE email = ? AND role = 'admin'`
  ).run(admin.email);
  syncSanitizedWhitelistSnapshot(loadAllAccounts());

  return { entries: listWhitelistEntries() };
}

export function listWhitelistEntries(): PublicWhitelistEntry[] {
  return loadAllAccounts()
    .map(toPublicEntry)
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
    throw new Error('Cette adresse e-mail appartient déjà à un utilisateur autorisé.');
  }

  const providedPassword = typeof params.password === 'string' ? params.password.trim() : '';
  if (providedPassword.length > 0) {
    validateNewPasswordPolicy(providedPassword, existingAdmin);
  }

  const nowIso = new Date().toISOString();
  const changingPassword = providedPassword.length > 0;
  const { salt, hash } = changingPassword
    ? hashPassword(providedPassword)
    : { salt: existingAdmin.passwordSalt, hash: existingAdmin.passwordHash };
  const nextHistory = changingPassword
    ? buildNextPasswordHistory(existingAdmin)
    : existingAdmin.passwordHistory;
  const nextExpiresAt = changingPassword
    ? computePasswordExpiresAt(nowIso)
    : existingAdmin.passwordExpiresAt || computePasswordExpiresAt(existingAdmin.passwordIssuedAt);

  const updatedAdmin: WhitelistRecord = {
    ...existingAdmin,
    email: nextEmail,
    passwordSalt: salt,
    passwordHash: hash,
    passwordIssuedAt: changingPassword ? nowIso : existingAdmin.passwordIssuedAt,
    passwordExpiresAt: nextExpiresAt,
    passwordVersion: existingAdmin.passwordVersion + 1,
    passwordHistory: nextHistory,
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
           password_expires_at = ?,
           password_version = ?,
           password_history_json = ?
       WHERE email = ? AND role = 'admin'`
    ).run(
      updatedAdmin.passwordSalt,
      updatedAdmin.passwordHash,
      updatedAdmin.passwordIssuedAt,
      updatedAdmin.passwordExpiresAt,
      updatedAdmin.passwordVersion,
      updatedAdmin.passwordHistory.length > 0 ? JSON.stringify(updatedAdmin.passwordHistory) : null,
      updatedAdmin.email
    );
  }
  if (changingPassword) {
    db.prepare(`UPDATE auth_sessions SET revoked_at = COALESCE(revoked_at, ?) WHERE email = ?`).run(
      nowIso,
      existingAdmin.email
    );
  }

  syncSanitizedWhitelistSnapshot(loadAllAccounts());
  const { token, sessionInfo } = signAndPersistSession(updatedAdmin, false);

  return {
    entry: toPublicEntry(updatedAdmin),
    entries: listWhitelistEntries(),
    token,
    session: sessionInfo,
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
  syncSanitizedWhitelistSnapshot(loadAllAccounts());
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
  return { status: 'active', currentExpiresAt: null };
}
