import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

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
  email: string;
  role: UserRole;
  pv: number; // passwordVersion for instant invalidation on password reset or removal
  exp: number;
  nonce: string;
}

export const PASSWORD_VALIDITY_HOURS = 48;
export const PASSWORD_VALIDITY_MS = PASSWORD_VALIDITY_HOURS * 60 * 60 * 1000;
const DEFAULT_ADMIN_EMAIL = 'hmeftah@system-dev.io';

const AUTH_DIR = path.resolve(process.cwd(), 'workspace', '.auth');
const STORE_FILE = path.join(AUTH_DIR, 'whitelist.json');
const LEGACY_ADMIN_FILE = path.join(AUTH_DIR, 'admin.json');

const EMAIL_RE = /^[^\s@\r\n]+@[^\s@\r\n]+\.[^\s@\r\n]+$/;

// Ephemeral fallback if SESSION_SECRET is unset (kept strictly in memory)
const SIGNING_KEY =
  process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 32
    ? process.env.SESSION_SECRET
    : crypto.randomBytes(32).toString('hex');

// Revoked token nonces (for immediate logout)
const revokedNonces = new Set<string>();

function ensureAuthDir(): void {
  fs.mkdirSync(AUTH_DIR, { recursive: true, mode: 0o700 });
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function getConfiguredAdminEmail(): string {
  return normalizeEmail(process.env.ADMIN_EMAIL || DEFAULT_ADMIN_EMAIL);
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

function loadStore(): StoredAuthStore | null {
  try {
    if (fs.existsSync(STORE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8')) as Partial<StoredAuthStore>;
      if (parsed.adminEmail && Array.isArray(parsed.entries)) {
        return {
          adminEmail: normalizeEmail(parsed.adminEmail),
          entries: parsed.entries,
        };
      }
    }

    // Migrate legacy admin.json if it exists from an earlier version
    if (fs.existsSync(LEGACY_ADMIN_FILE)) {
      const legacy = JSON.parse(fs.readFileSync(LEGACY_ADMIN_FILE, 'utf8')) as {
        email?: string;
        passwordSalt?: string;
        passwordHash?: string;
        createdAt?: string;
      };
      if (legacy.email && legacy.passwordSalt && legacy.passwordHash) {
        const nowIso = new Date().toISOString();
        const migrated: StoredAuthStore = {
          adminEmail: normalizeEmail(legacy.email),
          entries: [
            {
              email: normalizeEmail(legacy.email),
              role: 'admin',
              passwordSalt: legacy.passwordSalt,
              passwordHash: legacy.passwordHash,
              passwordIssuedAt: legacy.createdAt || nowIso,
              passwordExpiresAt: null,
              passwordVersion: 1,
              createdAt: legacy.createdAt || nowIso,
            },
          ],
        };
        saveStore(migrated);
        return migrated;
      }
    }
  } catch {
    return null;
  }
  return null;
}

function saveStore(store: StoredAuthStore): void {
  ensureAuthDir();
  fs.writeFileSync(STORE_FILE, JSON.stringify(store, null, 2), { encoding: 'utf8', mode: 0o600 });
}

export function getAuthConfigSummary(): {
  configured: boolean;
  whitelistCount: number;
} {
  const store = loadStore();
  if (!store) {
    return { configured: false, whitelistCount: 0 };
  }
  const memberCount = store.entries.filter((entry) => entry.role !== 'admin').length;
  return {
    configured: true,
    whitelistCount: memberCount,
  };
}

function signSessionToken(entry: WhitelistRecord): { token: string; exp: number } {
  const now = Date.now();
  let exp = now + PASSWORD_VALIDITY_MS;
  if (entry.passwordExpiresAt) {
    const passExp = Date.parse(entry.passwordExpiresAt);
    if (!Number.isNaN(passExp)) {
      exp = Math.min(exp, passExp);
    }
  }

  const nonce = crypto.randomBytes(12).toString('hex');
  const payload: SessionPayload = {
    email: entry.email,
    role: entry.role,
    pv: entry.passwordVersion,
    exp,
    nonce,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SIGNING_KEY).update(encoded).digest('base64url');
  return { token: `${encoded}.${sig}`, exp };
}

export function verifySessionToken(token: string | undefined): (SessionPayload & { passwordExpiresAt: string | null }) | null {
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
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SessionPayload;
    if (!payload.email || !payload.exp || payload.exp < Date.now()) return null;
    if (revokedNonces.has(payload.nonce)) return null;

    // Live check against the whitelist so removals and password resets revoke sessions immediately
    const store = loadStore();
    if (!store) return null;
    const entry = store.entries.find((item) => item.email === normalizeEmail(payload.email));
    if (!entry) return null;
    if (entry.passwordVersion !== payload.pv) return null;
    if (entry.passwordExpiresAt && Date.parse(entry.passwordExpiresAt) <= Date.now()) {
      return null;
    }

    return {
      ...payload,
      role: entry.role,
      passwordExpiresAt: entry.passwordExpiresAt,
    };
  } catch {
    return null;
  }
}

export function revokeSessionToken(token: string | undefined): void {
  const payload = verifySessionToken(token);
  if (payload?.nonce) {
    revokedNonces.add(payload.nonce);
  }
}

export function setupAdminAccount(
  email: string,
  password: string
): { email: string; role: UserRole; token: string; passwordExpiresAt: string | null } {
  if (loadStore()) {
    throw new Error('Un administrateur est déjà configuré.');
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
  };

  saveStore({
    adminEmail: cleanEmail,
    entries: [adminEntry],
  });

  const { token } = signSessionToken(adminEntry);
  return {
    email: adminEntry.email,
    role: adminEntry.role,
    token,
    passwordExpiresAt: null,
  };
}

export function loginWithWhitelist(
  email: string,
  password: string
): { email: string; role: UserRole; token: string; passwordExpiresAt: string | null } {
  const store = loadStore();
  if (!store) {
    throw new Error('Aucun compte administrateur configuré.');
  }

  const cleanEmail = normalizeEmail(email);
  const entry = store.entries.find((item) => item.email === cleanEmail);
  if (!entry) {
    throw new Error('Adresse e-mail absente de la liste blanche ou mot de passe invalide.');
  }

  let passwordValid = false;
  const envAdminPass = process.env.ADMIN_PASSWORD?.trim();
  if (entry.role === 'admin' && envAdminPass) {
    const providedBuf = Buffer.from(password, 'utf8');
    const expectedBuf = Buffer.from(envAdminPass, 'utf8');
    passwordValid =
      providedBuf.length === expectedBuf.length && crypto.timingSafeEqual(providedBuf, expectedBuf);
  } else {
    passwordValid = verifyScryptPassword(password, entry.passwordSalt, entry.passwordHash);
  }

  if (!passwordValid) {
    throw new Error('Adresse e-mail absente de la liste blanche ou mot de passe invalide.');
  }

  if (entry.passwordExpiresAt && Date.parse(entry.passwordExpiresAt) <= Date.now()) {
    throw new Error(
      'Ce mot de passe a expiré (validité 48h dépassée). Demandez un nouveau mot de passe à l’administrateur.'
    );
  }

  const { token } = signSessionToken(entry);
  return {
    email: entry.email,
    role: entry.role,
    token,
    passwordExpiresAt: entry.passwordExpiresAt,
  };
}

export function listWhitelistEntries(): PublicWhitelistEntry[] {
  const store = loadStore();
  if (!store) return [];
  const now = Date.now();
  return store.entries
    .filter((entry) => entry.role !== 'admin')
    .map((entry) => ({
      email: entry.email,
      role: entry.role,
      passwordIssuedAt: entry.passwordIssuedAt,
      passwordExpiresAt: entry.passwordExpiresAt,
      isExpired: entry.passwordExpiresAt ? Date.parse(entry.passwordExpiresAt) <= now : false,
      createdAt: entry.createdAt,
    }))
    .sort((a, b) => a.email.localeCompare(b.email));
}

export function upsertWhitelistMember(params: {
  email: string;
  password?: string;
}): { entry: PublicWhitelistEntry; issuedPassword: string } {
  const store = loadStore();
  if (!store) {
    throw new Error('Compte administrateur non initialisé.');
  }

  const cleanEmail = normalizeEmail(params.email);
  if (!isValidEmail(cleanEmail)) {
    throw new Error('Adresse e-mail invalide.');
  }

  const existingIndex = store.entries.findIndex((item) => item.email === cleanEmail);
  if (
    cleanEmail === getConfiguredAdminEmail() ||
    (existingIndex >= 0 && store.entries[existingIndex].role === 'admin')
  ) {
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

  let updated: WhitelistRecord;
  if (existingIndex >= 0) {
    const prev = store.entries[existingIndex];
    updated = {
      ...prev,
      passwordSalt: salt,
      passwordHash: hash,
      passwordIssuedAt: nowIso,
      passwordExpiresAt: expiresIso,
      passwordVersion: prev.passwordVersion + 1,
    };
    store.entries[existingIndex] = updated;
  } else {
    updated = {
      email: cleanEmail,
      role: 'member',
      passwordSalt: salt,
      passwordHash: hash,
      passwordIssuedAt: nowIso,
      passwordExpiresAt: expiresIso,
      passwordVersion: 1,
      createdAt: nowIso,
    };
    store.entries.push(updated);
  }

  saveStore(store);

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
  const store = loadStore();
  if (!store) {
    throw new Error('Compte administrateur non initialisé.');
  }
  const cleanEmail = normalizeEmail(email);
  const target = store.entries.find((item) => item.email === cleanEmail);
  if (!target) {
    throw new Error(`Adresse introuvable dans la liste blanche : ${cleanEmail}`);
  }
  if (target.role === 'admin') {
    throw new Error('Impossible de supprimer l’administrateur principal de la liste blanche.');
  }

  store.entries = store.entries.filter((item) => item.email !== cleanEmail);
  saveStore(store);
}

export type AuthorAccessStatus = 'admin' | 'active' | 'expired' | 'revoked';

export function getWhitelistAccessStatus(email: string, role?: UserRole): {
  status: AuthorAccessStatus;
  currentExpiresAt: string | null;
} {
  if (role === 'admin' || normalizeEmail(email) === 'admin@modelisation-app.local' || normalizeEmail(email) === getConfiguredAdminEmail()) {
    return { status: 'admin', currentExpiresAt: null };
  }
  const store = loadStore();
  if (!store) {
    return { status: 'revoked', currentExpiresAt: null };
  }
  const clean = normalizeEmail(email);
  const entry = store.entries.find((item) => item.email === clean);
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

