import 'dotenv/config';
import express, { NextFunction, Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import {
  confirmAdminTwoFactorEnrollment,
  confirmMemberEnrollment,
  disableAdminTwoFactor,
  forceMemberPasswordRotation,
  getAuthConfigSummary,
  inviteWhitelistMember,
  listWhitelistEntries,
  loginWithWhitelist,
  RateLimitError,
  removeWhitelistMember,
  resetMemberTwoFactor,
  revokeSessionToken,
  rotateOwnPassword,
  rotatePasswordWithToken,
  SessionPayload,
  setupAdminAccount,
  startAdminTwoFactorEnrollment,
  startMemberEnrollment,
  syncAdminFromEnv,
  updateAdminWhitelistAccount,
  verifySessionToken,
  verifySessionTokenWithReason,
  verifyTwoFactorLogin,
} from './server/auth.ts';
import {
  createComment,
  getCommentHistory,
  getDatabaseSummary,
  initializeCommentsDatabase,
  listComments,
  listCommentUserSummaries,
  resolveSafeBackupFile,
  runSqliteBackup,
  softDeleteComment,
  updateComment,
} from './server/commentsDb.ts';
import { installProcessErrorHandlers, isSqliteError, logErrorTrace } from './server/errorLogger.ts';
import { checkSqliteHealth, startHealthWatchdog } from './server/sqliteDb.ts';
import {
  commitLocal,
  ensureGitRepository,
  getGitDiff,
  listGitCommits,
  readFileAtCommit,
  restoreGitCommit,
} from './server/gitArchive.ts';
import {
  classifyFile,
  CURRENT_DIR,
  deleteCurrentFile,
  importFilesBatch,
  initializeWorkspace,
  isValidFilename,
  listCurrentFiles,
  PARENT_DIR,
  readCurrentFile,
  resolveSafeFilePath,
  syncIndexFile,
  writeCurrentFile,
} from './server/storage.ts';

interface AuthenticatedRequest extends Request {
  session?: SessionPayload & { passwordExpiresAt: string | null };
}

const SESSION_COOKIE_NAME = 'modelisation_session';
const SESSION_COOKIE_MAX_AGE_SECONDS = 48 * 60 * 60;

function isHttpsRequest(req: Request): boolean {
  if (req.secure) return true;
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  return forwardedProto === 'https';
}

function setSessionCookie(req: Request, res: Response, token: string): void {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'HttpOnly',
    'Path=/',
    `Max-Age=${SESSION_COOKIE_MAX_AGE_SECONDS}`,
  ];
  if (isHttpsRequest(req)) {
    parts.push('SameSite=None', 'Secure', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req: Request, res: Response): void {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'HttpOnly',
    'Path=/',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ];
  if (isHttpsRequest(req)) {
    parts.push('SameSite=None', 'Secure', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function extractCookieToken(req: Request): string | undefined {
  const cookieHeader = req.headers.cookie;
  if (!cookieHeader) return undefined;
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    const key = pair.slice(0, idx).trim();
    if (key === SESSION_COOKIE_NAME) {
      const rawVal = pair.slice(idx + 1).trim();
      if (!rawVal) return undefined;
      try {
        return decodeURIComponent(rawVal);
      } catch {
        return rawVal;
      }
    }
  }
  return undefined;
}

function extractBearerToken(req: Request): string | undefined {
  const header = req.headers.authorization;
  if (typeof header === 'string') {
    const match = header.match(/^Bearer\s+(.+)$/i);
    if (match?.[1]) return match[1].trim();
  }
  const fallbackHeader = req.headers['x-session-token'];
  if (typeof fallbackHeader === 'string' && fallbackHeader.trim()) {
    return fallbackHeader.trim();
  }
  return extractCookieToken(req);
}

function requireWhitelistAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  const payload = verifySessionToken(token);
  if (!payload) {
    res.status(401).json({
      error: 'Authentification requise (session expirée ou non connectée).',
    });
    return;
  }
  req.session = payload;
  next();
}

function requireAdminAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  const payload = verifySessionToken(token);
  if (!payload) {
    res.status(401).json({
      error: 'Connexion administrateur requise.',
    });
    return;
  }
  if (payload.role !== 'admin') {
    res.status(403).json({
      error: 'Action réservée à l’administrateur (l’import et l’édition sont réservés à l’administrateur).',
    });
    return;
  }
  req.session = payload;
  next();
}

function getCommitAuthorEmail(session: SessionPayload): string {
  return session.role === 'admin' ? 'admin@modelisation-app.local' : session.email;
}

function collectDeployStackFiles(): Array<{ path: string; category: string; language: string; content: string }> {
  const deployRoot = path.resolve(process.cwd(), 'deploy');
  if (!fs.existsSync(deployRoot)) return [];

  const results: Array<{ path: string; category: string; language: string; content: string }> = [];

  function walk(dir: string): void {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        const rel = path.relative(deployRoot, full).replace(/\\/g, '/');
        let category = 'Déploiement';
        if (rel.startsWith('backend/')) category = 'Backend Go';
        else if (rel.startsWith('frontend/')) category = 'Frontend Vue.js';
        else if (rel.startsWith('crowdsec/')) category = 'CrowdSec';
        else if (rel.startsWith('traefik/')) category = "Let's Encrypt & TLS";
        else if (rel.includes('docker')) category = 'Docker';

        let language = 'text';
        if (rel.endsWith('.go')) language = 'go';
        else if (rel.endsWith('.vue')) language = 'vue';
        else if (rel.endsWith('.yml') || rel.endsWith('.yaml')) language = 'yaml';
        else if (rel.endsWith('.json')) language = 'json';
        else if (rel.endsWith('Dockerfile')) language = 'dockerfile';
        else if (rel.endsWith('.md')) language = 'markdown';
        else if (rel.endsWith('.ts') || rel.endsWith('.js')) language = 'typescript';

        results.push({
          path: `deploy/${rel}`,
          category,
          language,
          content: fs.readFileSync(full, 'utf8'),
        });
      }
    }
  }

  walk(deployRoot);
  return results.sort((a, b) => a.path.localeCompare(b.path));
}

async function startServer(): Promise<void> {
  installProcessErrorHandlers();
  initializeWorkspace();
  ensureGitRepository();
  initializeCommentsDatabase();
  syncAdminFromEnv();
  if (listGitCommits(1).length === 0) {
    commitLocal({
      message: 'Version initiale du répertoire de modélisation',
      authorEmail: 'system@modelisation-app.local',
      allowEmpty: true,
    });
  }

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '150mb' }));

  // Disable caching on all API routes & trace dropped connections / stalled requests
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.setHeader('Vary', 'Authorization, X-Session-Token, Cookie');

    const startedAt = Date.now();
    const safePath = req.path;

    req.on('aborted', () => {
      if (!res.writableEnded) {
        logErrorTrace(
          'CONNECTION_DOWN',
          `Client connection aborted before response completed (${req.method} ${safePath})`,
          new Error('HTTP connection aborted by peer'),
          { method: req.method, path: safePath, durationMs: Date.now() - startedAt }
        );
      }
    });

    const slowTimer = setTimeout(() => {
      if (!res.writableEnded) {
        logErrorTrace(
          'CONTAINER_UNRESPONSIVE',
          `API request exceeded 25s without completing (${req.method} ${safePath})`,
          new Error('API request timeout threshold reached'),
          { method: req.method, path: safePath, durationMs: Date.now() - startedAt }
        );
      }
    }, 25000);
    slowTimer.unref();

    res.on('finish', () => clearTimeout(slowTimer));
    res.on('close', () => clearTimeout(slowTimer));

    // CSRF defense-in-depth for cookie-authenticated state-changing requests
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      const originHeader = req.headers.origin;
      const hasExplicitHeader =
        Boolean(req.headers.authorization) ||
        Boolean(req.headers['x-session-token']) ||
        Boolean(req.headers['x-requested-with']);
      if (originHeader && !hasExplicitHeader && extractCookieToken(req)) {
        try {
          const originHost = new URL(originHeader).host.toLowerCase();
          const expectedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
            .split(',')[0]
            .trim()
            .toLowerCase();
          if (expectedHost && originHost !== expectedHost) {
            res.status(403).json({ error: 'Origine de requête non autorisée.' });
            return;
          }
        } catch {
          res.status(403).json({ error: 'En-tête Origin invalide.' });
          return;
        }
      }
    }

    next();
  });

  // --- Health & Readiness Probe (SQLite3 + Container Liveness) ---
  app.get('/api/health', (_req: Request, res: Response) => {
    const sqlite = checkSqliteHealth();
    if (!sqlite.ok) {
      res.status(503).json({
        ok: false,
        sqlite: 'down',
        error: 'Base de données SQLite3 indisponible.',
        timestamp: new Date().toISOString(),
      });
      return;
    }
    res.json({
      ok: true,
      sqlite: 'up',
      latencyMs: sqlite.latencyMs,
      timestamp: new Date().toISOString(),
    });
  });

  // --- Whitelist & 48-Hour Password Authentication Routes ---
  app.get('/api/auth/status', (req: Request, res: Response) => {
    try {
      const summary = getAuthConfigSummary();
      const token = extractBearerToken(req);
      const { session, reason } = verifySessionTokenWithReason(token);
      if (token && !session) {
        console.warn(`[auth] /api/auth/status rejected presented session token (reason=${reason || 'unknown'})`);
      }
      res.json({
        configured: summary.configured,
        authenticated: Boolean(session),
        email: session?.email,
        role: session?.role,
        passwordExpiresAt: session?.passwordExpiresAt ?? null,
        whitelistCount: session?.role === 'admin' ? summary.whitelistCount : 0,
        session: session?.sessionInfo ?? null,
        ...(token && !session ? { authError: reason || 'invalid_session' } : {}),
      });
    } catch (err) {
      logErrorTrace(
        isSqliteError(err) ? 'SQLITE_ERROR' : 'SERVER_ERROR',
        'Failed to read authentication status',
        err,
        { route: '/api/auth/status' }
      );
      res.status(503).json({ error: 'Base SQLite3 ou service d’authentification indisponible.' });
    }
  });

  app.post('/api/auth/setup', (req: Request, res: Response) => {
    try {
      const { email, password } = req.body as { email?: string; password?: string };
      if (typeof email !== 'string' || typeof password !== 'string') {
        res.status(400).json({ error: 'Adresse e-mail et mot de passe requis.' });
        return;
      }
      const result = setupAdminAccount(email, password);
      const summary = getAuthConfigSummary();
      setSessionCookie(req, res, result.token);
      res.status(201).json({
        authenticated: true,
        email: result.email,
        role: result.role,
        passwordExpiresAt: result.passwordExpiresAt,
        whitelistCount: summary.whitelistCount,
        token: result.token,
        session: result.session,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Erreur lors de la configuration.' });
    }
  });

  app.post('/api/auth/login', async (req: Request, res: Response) => {
    try {
      const { email, password } = req.body as { email?: string; password?: string };
      if (typeof email !== 'string' || typeof password !== 'string') {
        res.status(400).json({ error: 'Adresse e-mail et mot de passe requis.' });
        return;
      }
      const result = await loginWithWhitelist(email, password);
      if (result.kind === 'requires_2fa') {
        res.json({
          authenticated: false,
          requiresTwoFactor: true,
          email: result.email,
          role: result.role,
          challengeToken: result.challengeToken,
          recoveryCodesRemaining: result.recoveryCodesRemaining,
        });
        return;
      }
      if (result.kind === 'requires_2fa_setup') {
        res.json({
          authenticated: false,
          requiresTwoFactorSetup: true,
          email: result.email,
          role: result.role,
          enrollmentToken: result.enrollmentToken,
          manualSecret: result.manualSecret,
          otpAuthUri: result.otpAuthUri,
          qrCodeDataUrl: result.qrCodeDataUrl,
        });
        return;
      }
      if (result.kind === 'requires_password_rotation') {
        res.json({
          authenticated: false,
          requiresPasswordRotation: true,
          email: result.email,
          role: result.role,
          rotationToken: result.rotationToken,
          passwordExpiredAt: result.passwordExpiredAt,
          rotationDays: result.rotationDays,
        });
        return;
      }
      const summary = getAuthConfigSummary();
      setSessionCookie(req, res, result.token);
      res.json({
        authenticated: true,
        email: result.email,
        role: result.role,
        passwordExpiresAt: result.passwordExpiresAt,
        whitelistCount: result.role === 'admin' ? summary.whitelistCount : 0,
        token: result.token,
        session: result.session,
      });
    } catch (err) {
      if (err instanceof RateLimitError) {
        res.setHeader('Retry-After', String(err.retryAfterSeconds));
        res.status(429).json({ error: err.message });
        return;
      }
      res.status(401).json({ error: err instanceof Error ? err.message : 'Accès refusé.' });
    }
  });

  app.post('/api/auth/login/verify-2fa', (req: Request, res: Response) => {
    try {
      const { challengeToken, code, useRecoveryCode } = req.body as {
        challengeToken?: string;
        code?: string;
        useRecoveryCode?: boolean;
      };
      if (typeof challengeToken !== 'string' || typeof code !== 'string') {
        res.status(400).json({ error: 'Jeton de vérification et code 2FA requis.' });
        return;
      }
      const result = verifyTwoFactorLogin({
        challengeToken,
        code,
        useRecoveryCode: Boolean(useRecoveryCode),
      });
      if (result.kind === 'requires_password_rotation') {
        res.json({
          authenticated: false,
          requiresPasswordRotation: true,
          email: result.email,
          role: result.role,
          rotationToken: result.rotationToken,
          passwordExpiredAt: result.passwordExpiredAt,
          rotationDays: result.rotationDays,
          usedRecoveryCode: result.usedRecoveryCode,
          recoveryCodesRemaining: result.recoveryCodesRemaining,
        });
        return;
      }
      const summary = getAuthConfigSummary();
      setSessionCookie(req, res, result.token);
      res.json({
        authenticated: true,
        email: result.email,
        role: result.role,
        passwordExpiresAt: result.passwordExpiresAt,
        whitelistCount: result.role === 'admin' ? summary.whitelistCount : 0,
        token: result.token,
        session: result.session,
        usedRecoveryCode: result.usedRecoveryCode,
        recoveryCodesRemaining: result.recoveryCodesRemaining,
      });
    } catch (err) {
      if (err instanceof RateLimitError) {
        res.setHeader('Retry-After', String(err.retryAfterSeconds));
        res.status(429).json({ error: err.message });
        return;
      }
      res.status(401).json({ error: err instanceof Error ? err.message : 'Code 2FA invalide.' });
    }
  });

  app.post('/api/auth/password/rotate', (req: Request, res: Response) => {
    try {
      const { rotationToken, currentPassword, newPassword } = req.body as {
        rotationToken?: string;
        currentPassword?: string;
        newPassword?: string;
      };
      if (typeof newPassword !== 'string') {
        res.status(400).json({ error: 'Nouveau mot de passe requis.' });
        return;
      }

      const result =
        typeof rotationToken === 'string' && rotationToken.trim()
          ? rotatePasswordWithToken({ rotationToken: rotationToken.trim(), newPassword })
          : (() => {
              const session = verifySessionToken(extractBearerToken(req));
              if (!session) {
                throw Object.assign(new Error('Authentification requise pour changer votre mot de passe.'), {
                  statusCode: 401,
                });
              }
              if (typeof currentPassword !== 'string' || !currentPassword) {
                throw new Error('Mot de passe actuel requis.');
              }
              return rotateOwnPassword({
                email: session.email,
                currentPassword,
                newPassword,
              });
            })();

      const summary = getAuthConfigSummary();
      setSessionCookie(req, res, result.token);
      res.json({
        authenticated: true,
        email: result.email,
        role: result.role,
        passwordExpiresAt: result.passwordExpiresAt,
        whitelistCount: result.role === 'admin' ? summary.whitelistCount : 0,
        token: result.token,
        session: result.session,
      });
    } catch (err) {
      if (err instanceof RateLimitError) {
        res.setHeader('Retry-After', String(err.retryAfterSeconds));
        res.status(429).json({ error: err.message });
        return;
      }
      const statusCode = (err as Error & { statusCode?: number }).statusCode || 400;
      res.status(statusCode).json({
        error: err instanceof Error ? err.message : 'Impossible de mettre à jour le mot de passe.',
      });
    }
  });

  app.post('/api/auth/enroll/start', async (req: Request, res: Response) => {
    try {
      const { email, inviteCode, password } = req.body as {
        email?: string;
        inviteCode?: string;
        password?: string;
      };
      if (typeof email !== 'string' || typeof inviteCode !== 'string' || typeof password !== 'string') {
        res.status(400).json({ error: 'Adresse e-mail, code d’invitation et mot de passe personnel requis.' });
        return;
      }
      const result = await startMemberEnrollment({ email, inviteCode, password });
      res.json(result);
    } catch (err) {
      if (err instanceof RateLimitError) {
        res.setHeader('Retry-After', String(err.retryAfterSeconds));
        res.status(429).json({ error: err.message });
        return;
      }
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Impossible de démarrer l’activation 2FA.',
      });
    }
  });

  app.post('/api/auth/enroll/confirm', (req: Request, res: Response) => {
    try {
      const { enrollmentToken, code } = req.body as { enrollmentToken?: string; code?: string };
      if (typeof enrollmentToken !== 'string' || typeof code !== 'string') {
        res.status(400).json({ error: 'Jeton d’activation et code 2FA à 6 chiffres requis.' });
        return;
      }
      const result = confirmMemberEnrollment({ enrollmentToken, code });
      setSessionCookie(req, res, result.token);
      res.status(201).json({
        authenticated: true,
        email: result.email,
        role: result.role,
        passwordExpiresAt: result.passwordExpiresAt,
        whitelistCount: 0,
        token: result.token,
        session: result.session,
        recoveryCodes: result.recoveryCodes,
      });
    } catch (err) {
      if (err instanceof RateLimitError) {
        res.setHeader('Retry-After', String(err.retryAfterSeconds));
        res.status(429).json({ error: err.message });
        return;
      }
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Impossible de confirmer l’activation 2FA.',
      });
    }
  });

  app.post('/api/auth/2fa/admin/setup', requireAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const result = await startAdminTwoFactorEnrollment(req.session!.email);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Impossible de préparer la configuration 2FA administrateur.',
      });
    }
  });

  app.post('/api/auth/2fa/admin/confirm', requireAdminAuth, (req: AuthenticatedRequest, res: Response) => {
    try {
      const { setupToken, code } = req.body as { setupToken?: string; code?: string };
      if (typeof setupToken !== 'string' || typeof code !== 'string') {
        res.status(400).json({ error: 'Jeton de configuration et code 2FA à 6 chiffres requis.' });
        return;
      }
      const result = confirmAdminTwoFactorEnrollment({
        adminEmail: req.session!.email,
        setupToken,
        code,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Impossible d’activer la 2FA administrateur.',
      });
    }
  });

  app.post('/api/auth/2fa/admin/disable', requireAdminAuth, (req: AuthenticatedRequest, res: Response) => {
    try {
      const { password, code, useRecoveryCode } = req.body as {
        password?: string;
        code?: string;
        useRecoveryCode?: boolean;
      };
      if (typeof password !== 'string' || typeof code !== 'string') {
        res.status(400).json({ error: 'Mot de passe administrateur et code 2FA requis.' });
        return;
      }
      const result = disableAdminTwoFactor({
        adminEmail: req.session!.email,
        password,
        code,
        useRecoveryCode: Boolean(useRecoveryCode),
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Impossible de désactiver la 2FA administrateur.',
      });
    }
  });

  app.post('/api/auth/logout', (req: Request, res: Response) => {
    revokeSessionToken(extractBearerToken(req));
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  app.get('/api/auth/whitelist', requireAdminAuth, (_req: AuthenticatedRequest, res: Response) => {
    res.json({ entries: listWhitelistEntries() });
  });

  app.patch('/api/auth/whitelist/admin', requireAdminAuth, (req: AuthenticatedRequest, res: Response) => {
    try {
      const { email, password } = req.body as { email?: string; password?: string };
      const result = updateAdminWhitelistAccount({
        email: typeof email === 'string' ? email : undefined,
        password: typeof password === 'string' ? password : undefined,
      });
      setSessionCookie(req, res, result.token);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Impossible de mettre à jour le compte administrateur.',
      });
    }
  });

  app.post('/api/auth/whitelist', requireAdminAuth, (req: AuthenticatedRequest, res: Response) => {
    try {
      const { email } = req.body as { email?: string };
      if (typeof email !== 'string') {
        res.status(400).json({ error: 'Adresse e-mail requise.' });
        return;
      }
      const result = inviteWhitelistMember({ email });
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Impossible de créer l’invitation 2FA.' });
    }
  });

  app.post('/api/auth/whitelist/:email/reset-2fa', requireAdminAuth, (req: AuthenticatedRequest, res: Response) => {
    try {
      const targetEmail = decodeURIComponent(String(req.params.email || ''));
      const result = resetMemberTwoFactor(targetEmail);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Impossible de réinitialiser la 2FA.' });
    }
  });

  app.post(
    '/api/auth/whitelist/:email/force-rotation',
    requireAdminAuth,
    (req: AuthenticatedRequest, res: Response) => {
      try {
        const targetEmail = decodeURIComponent(String(req.params.email || ''));
        const result = forceMemberPasswordRotation(targetEmail);
        res.json(result);
      } catch (err) {
        res.status(400).json({
          error:
            err instanceof Error
              ? err.message
              : 'Impossible de forcer la rotation du mot de passe.',
        });
      }
    }
  );

  app.delete('/api/auth/whitelist/:email', requireAdminAuth, (req: AuthenticatedRequest, res: Response) => {
    try {
      const targetEmail = decodeURIComponent(String(req.params.email || ''));
      removeWhitelistMember(targetEmail);
      res.json({ ok: true, entries: listWhitelistEntries() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Impossible de supprimer cette adresse.' });
    }
  });

  // --- HTML & CSS Workspace Directory Routes ---
  app.get('/api/files', requireWhitelistAuth, (_req: AuthenticatedRequest, res: Response) => {
    try {
      const files = listCurrentFiles();
      res.json({
        directory: {
          parent: path.basename(PARENT_DIR),
          active: 'current',
          archives: 'git local (main)',
        },
        files,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Impossible de lister les fichiers.' });
    }
  });

  app.post('/api/files/import', requireAdminAuth, (req: AuthenticatedRequest, res: Response) => {
    try {
      const { files, mode, autoSyncIndex, label, skipCommit, totalBatchCount } = req.body as {
        files?: Array<{ name: string; content: string; encoding?: 'utf8' | 'base64' }>;
        mode?: 'merge' | 'replace';
        autoSyncIndex?: boolean;
        label?: string;
        skipCommit?: boolean;
        totalBatchCount?: number;
      };
      if (!Array.isArray(files) || files.length === 0) {
        res.status(400).json({ error: 'Aucun fichier HTML, CSS, média ou document (PDF, DOCX, XLSX) à importer.' });
        return;
      }
      const importMode = mode === 'replace' ? 'replace' : 'merge';
      const deferCommit = Boolean(skipCommit);
      const result = importFilesBatch({
        files,
        mode: importMode,
        autoSyncIndex: deferCommit ? false : Boolean(autoSyncIndex),
        skipAutoIndex: deferCommit,
      });

      if (deferCommit) {
        res.status(201).json({
          importedCount: result.importedCount,
          partial: true,
        });
        return;
      }

      const displayCount =
        typeof totalBatchCount === 'number' &&
        Number.isInteger(totalBatchCount) &&
        totalBatchCount >= result.importedCount &&
        totalBatchCount <= 5000
          ? totalBatchCount
          : result.importedCount;

      const commitMessage =
        typeof label === 'string' && label.trim()
          ? label.trim()
          : importMode === 'replace'
            ? `Remplacement par import (${displayCount} fichiers)`
            : `Import de ${displayCount} fichier(s)`;
      const archive = commitLocal({
        message: commitMessage,
        authorEmail: getCommitAuthorEmail(req.session!),
      });
      res.status(201).json({
        ...result,
        importedCount: displayCount,
        archive,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Erreur lors de l’import du dossier.' });
    }
  });

  app.post('/api/files', requireAdminAuth, (req: AuthenticatedRequest, res: Response) => {
    try {
      const { name, content, label } = req.body as { name?: string; content?: string; label?: string };
      if (typeof name !== 'string' || typeof content !== 'string') {
        res.status(400).json({ error: 'Nom de fichier et contenu requis.' });
        return;
      }
      if (!isValidFilename(name)) {
        res.status(400).json({ error: 'Nom de fichier invalide (.html ou .css uniquement).' });
        return;
      }
      const target = resolveSafeFilePath(CURRENT_DIR, name);
      if (fs.existsSync(target)) {
        res.status(409).json({ error: `Le fichier ${name} existe déjà.` });
        return;
      }
      const result = writeCurrentFile(name, content);
      const archive = commitLocal({
        message: typeof label === 'string' && label.trim() ? label.trim() : `Création de ${name}`,
        authorEmail: getCommitAuthorEmail(req.session!),
      });
      res.status(201).json({
        file: result.file,
        archive,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Erreur de création.' });
    }
  });

  app.get('/api/files/*', requireWhitelistAuth, (req: AuthenticatedRequest, res: Response) => {
    try {
      const relPath = String((req.params as Record<string, string>)[0] || '');
      const file = readCurrentFile(relPath);
      res.json(file);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Fichier introuvable.' });
    }
  });

  app.put('/api/files/*', requireAdminAuth, (req: AuthenticatedRequest, res: Response) => {
    try {
      const relPath = String((req.params as Record<string, string>)[0] || '');
      const { content, label } = req.body as { content?: string; label?: string };
      if (typeof content !== 'string') {
        res.status(400).json({ error: 'Contenu requis.' });
        return;
      }
      const result = writeCurrentFile(relPath, content);
      const archive = commitLocal({
        message:
          typeof label === 'string' && label.trim()
            ? label.trim()
            : result.existed
              ? `Modification de ${result.file.name}`
              : `Création de ${result.file.name}`,
        authorEmail: getCommitAuthorEmail(req.session!),
      });
      res.json({
        file: result.file,
        archive,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Erreur de sauvegarde.' });
    }
  });

  app.delete('/api/files/*', requireAdminAuth, (req: AuthenticatedRequest, res: Response) => {
    try {
      const relPath = String((req.params as Record<string, string>)[0] || '');
      const { deletedName } = deleteCurrentFile(relPath);
      const archive = commitLocal({
        message: `Suppression de ${deletedName}`,
        authorEmail: getCommitAuthorEmail(req.session!),
      });
      res.json({ archive });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Erreur de suppression.' });
    }
  });

  app.post('/api/index/sync', requireAdminAuth, (req: AuthenticatedRequest, res: Response) => {
    try {
      const result = syncIndexFile();
      const archive = commitLocal({
        message: 'Synchronisation automatique de index.html',
        authorEmail: getCommitAuthorEmail(req.session!),
      });
      res.json({
        file: result.file,
        archive,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Erreur de synchronisation.' });
    }
  });

  // --- Local Git History & Diff Routes ---
  app.get('/api/archives', requireWhitelistAuth, (_req: AuthenticatedRequest, res: Response) => {
    try {
      const archives = listGitCommits(50);
      res.json({
        parentDirectory: path.basename(PARENT_DIR),
        archivesPath: 'git local · branche main',
        archives,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Impossible de lire l’historique Git.' });
    }
  });

  app.post('/api/archives', requireAdminAuth, (req: AuthenticatedRequest, res: Response) => {
    try {
      const { label } = req.body as { label?: string };
      const commit = commitLocal({
        message: typeof label === 'string' && label.trim() ? label.trim() : 'Commit manuel',
        authorEmail: getCommitAuthorEmail(req.session!),
        allowEmpty: true,
      });
      res.status(201).json(commit);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Impossible de créer le commit Git.' });
    }
  });

  app.get('/api/archives/:id/files/*', requireWhitelistAuth, (req: AuthenticatedRequest, res: Response) => {
    try {
      const relPath = String((req.params as Record<string, string>)[0] || '');
      const result = readFileAtCommit(String(req.params.id), relPath);
      res.json(result);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Fichier introuvable dans ce commit.' });
    }
  });

  app.post('/api/archives/:id/restore', requireAdminAuth, (req: AuthenticatedRequest, res: Response) => {
    try {
      const result = restoreGitCommit({
        commitHash: String(req.params.id),
        authorEmail: getCommitAuthorEmail(req.session!),
      });
      res.json({
        restoredFrom: result.restoredFrom,
        safetyBackup: result.commit,
        files: listCurrentFiles(),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Impossible de restaurer ce commit.' });
    }
  });

  app.get('/api/git/diff', requireWhitelistAuth, (req: AuthenticatedRequest, res: Response) => {
    try {
      const from = typeof req.query.from === 'string' ? req.query.from : '';
      const to = typeof req.query.to === 'string' ? req.query.to : 'HEAD';
      const mode = req.query.mode === 'commit' ? 'commit' : 'compare';
      const file = typeof req.query.file === 'string' ? req.query.file : undefined;
      if (!from) {
        res.status(400).json({ error: 'Paramètre de commit source (from) requis.' });
        return;
      }
      const result = getGitDiff({
        fromHash: from,
        toHash: to,
        mode,
        filePath: file,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Impossible de calculer git diff.' });
    }
  });

  // --- SQLite3 User Comments, Full History & Daily Backups ---
  app.get('/api/comments', requireWhitelistAuth, (req: AuthenticatedRequest, res: Response) => {
    try {
      const pagePath = typeof req.query.page === 'string' ? req.query.page : undefined;
      const authorKey = typeof req.query.author === 'string' ? req.query.author : undefined;
      const includeDeleted = req.query.includeDeleted === '1' || req.query.includeDeleted === 'true';
      const comments = listComments({
        pagePath,
        authorKey,
        includeDeleted,
        session: req.session,
      });
      res.json({ comments });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Impossible de charger les commentaires.' });
    }
  });

  app.get('/api/comments/users', requireWhitelistAuth, (_req: AuthenticatedRequest, res: Response) => {
    try {
      res.json({ users: listCommentUserSummaries() });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Impossible de lister les auteurs.' });
    }
  });

  app.get('/api/comments/backups', requireWhitelistAuth, (_req: AuthenticatedRequest, res: Response) => {
    try {
      res.json(getDatabaseSummary());
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Impossible de lire les sauvegardes SQLite3.' });
    }
  });

  app.post('/api/comments/backups', requireAdminAuth, async (_req: AuthenticatedRequest, res: Response) => {
    try {
      const backupRecord = await runSqliteBackup('manual');
      res.status(201).json({
        backup: backupRecord,
        summary: getDatabaseSummary(),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Échec de la sauvegarde SQLite3.' });
    }
  });

  app.get(
    '/api/comments/backups/:filename/download',
    requireAdminAuth,
    (req: AuthenticatedRequest, res: Response) => {
      try {
        const filename = String(req.params.filename || '');
        const filePath = resolveSafeBackupFile(filename);
        res.setHeader('Content-Type', 'application/vnd.sqlite3');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.download(filePath, path.basename(filePath));
      } catch (err) {
        res.status(404).json({ error: err instanceof Error ? err.message : 'Sauvegarde introuvable.' });
      }
    }
  );

  app.get('/api/comments/:id/history', requireWhitelistAuth, (req: AuthenticatedRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Identifiant de commentaire invalide.' });
        return;
      }
      res.json({ history: getCommentHistory(id) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Impossible de lire l’historique.' });
    }
  });

  app.post('/api/comments', requireWhitelistAuth, (req: AuthenticatedRequest, res: Response) => {
    try {
      const { pagePath, selectedText, contextPrefix, contextSuffix, occurrenceIndex, body } = req.body as {
        pagePath?: string;
        selectedText?: string;
        contextPrefix?: string;
        contextSuffix?: string;
        occurrenceIndex?: number;
        body?: string;
      };
      if (typeof pagePath !== 'string' || typeof selectedText !== 'string' || typeof body !== 'string') {
        res.status(400).json({ error: 'Page, texte ciblé et contenu du commentaire requis.' });
        return;
      }
      const comment = createComment({
        pagePath,
        selectedText,
        contextPrefix: typeof contextPrefix === 'string' ? contextPrefix : '',
        contextSuffix: typeof contextSuffix === 'string' ? contextSuffix : '',
        occurrenceIndex: typeof occurrenceIndex === 'number' ? occurrenceIndex : 0,
        body,
        session: req.session!,
      });
      res.status(201).json({ comment });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Impossible de créer le commentaire.' });
    }
  });

  app.patch('/api/comments/:id', requireWhitelistAuth, (req: AuthenticatedRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Identifiant de commentaire invalide.' });
        return;
      }
      const { body, status } = req.body as { body?: string; status?: 'active' | 'resolved' };
      const comment = updateComment({
        id,
        body: typeof body === 'string' ? body : undefined,
        status: status === 'active' || status === 'resolved' ? status : undefined,
        session: req.session!,
      });
      res.json({ comment });
    } catch (err) {
      const statusCode = (err as Error & { statusCode?: number }).statusCode || 400;
      res.status(statusCode).json({ error: err instanceof Error ? err.message : 'Modification refusée.' });
    }
  });

  app.delete('/api/comments/:id', requireWhitelistAuth, (req: AuthenticatedRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Identifiant de commentaire invalide.' });
        return;
      }
      const comment = softDeleteComment({
        id,
        session: req.session!,
      });
      res.json({ comment });
    } catch (err) {
      const statusCode = (err as Error & { statusCode?: number }).statusCode || 400;
      res.status(statusCode).json({ error: err instanceof Error ? err.message : 'Suppression refusée.' });
    }
  });

  // --- Production Go / Vue.js / Docker / CrowdSec / Let's Encrypt Blueprint Files ---
  app.get('/api/stack', requireAdminAuth, (_req: AuthenticatedRequest, res: Response) => {
    try {
      const files = collectDeployStackFiles();
      res.json({ files });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Erreur de lecture du stack.' });
    }
  });

  // --- HTML/CSS/Frameset Directory Preview Route ---
  const sendWorkspacePreviewFile = (res: Response, relPath: string): boolean => {
    try {
      const filePath = resolveSafeFilePath(CURRENT_DIR, relPath);
      if (!fs.existsSync(filePath)) return false;

      const info = classifyFile(relPath);
      const safeDownloadName = path.basename(filePath).replace(/[^a-zA-Z0-9._-]/g, '_');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Type', info.mimeType);

      if (info.kind === 'pdf') {
        res.setHeader('Content-Disposition', `inline; filename="${safeDownloadName}"`);
        res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'self'; frame-ancestors 'self';");
      } else if (info.kind === 'docx' || info.kind === 'xlsx' || info.kind === 'xls') {
        res.setHeader('Content-Disposition', `attachment; filename="${safeDownloadName}"`);
        res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox;");
      } else {
        // Allow same-origin framesets, styles, images, SWF objects, and report scripts.
        res.setHeader(
          'Content-Security-Policy',
          "default-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; frame-src 'self'; img-src 'self' data: blob: https: http:; style-src 'self' 'unsafe-inline'; object-src 'self'; base-uri 'self';"
        );
      }

      res.send(fs.readFileSync(filePath));
      return true;
    } catch {
      return false;
    }
  };

  app.get(['/preview', '/preview/', '/current', '/current/'], (_req: Request, res: Response) => {
    res.redirect('/preview/index.html');
  });

  app.get(['/preview/*', '/current/*'], (req: Request, res: Response) => {
    const relPath = String((req.params as Record<string, string>)[0] || 'index.html');
    if (sendWorkspacePreviewFile(res, relPath)) return;
    res.status(404).type('text/plain; charset=utf-8').send('Ressource introuvable dans le répertoire.');
  });

  // Resolve root-relative/global workspace URLs (e.g. /content/..., /images/..., /images_externes/...)
  // when referenced from imported HTML pages without a /preview/ prefix.
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      next();
      return;
    }
    const reqPath = req.path;
    if (reqPath === '/favicon.ico') {
      const faviconPath = path.resolve(
        process.cwd(),
        process.env.NODE_ENV === 'production' ? 'dist/favicon.svg' : 'public/favicon.svg'
      );
      if (fs.existsSync(faviconPath)) {
        res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.sendFile(faviconPath);
        return;
      }
    }
    if (
      reqPath === '/' ||
      reqPath === '/favicon.svg' ||
      reqPath === '/favicon.ico' ||
      reqPath.startsWith('/api/') ||
      reqPath.startsWith('/src/') ||
      reqPath.startsWith('/assets/') ||
      reqPath.startsWith('/@') ||
      reqPath.startsWith('/node_modules/')
    ) {
      next();
      return;
    }
    if (reqPath === '/index.html') {
      const referer = req.headers.referer || '';
      if (!referer.includes('/preview/') && !referer.includes('/current/')) {
        next();
        return;
      }
    }
    const candidate = reqPath.replace(/^\/+/, '');
    if (candidate && isValidFilename(candidate) && sendWorkspacePreviewFile(res, candidate)) {
      return;
    }
    next();
  });

  // --- Vite / Production Frontend Mounting ---
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // Global Express error handler with SQLite & server trace classification
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    const sqliteFailure = isSqliteError(err);
    logErrorTrace(
      sqliteFailure ? 'SQLITE_ERROR' : 'SERVER_ERROR',
      `Unhandled Express route error (${req.method} ${req.path})`,
      err,
      { method: req.method, path: req.path }
    );
    if (!res.headersSent) {
      res.status(sqliteFailure ? 503 : 500).json({
        error: sqliteFailure
          ? 'Erreur de base de données SQLite3. Consultez les logs serveur.'
          : 'Erreur interne du serveur.',
      });
    }
  });

  const PORT = Number(process.env.PORT) || 3000;
  const httpServer = app.listen(PORT, '0.0.0.0', () => {
    console.log(`modelisation-app server running on http://0.0.0.0:${PORT}`);
    startHealthWatchdog(30000);
  });

  httpServer.on('error', (err) => {
    logErrorTrace(
      'CONNECTION_DOWN',
      `HTTP server socket error on port ${PORT}`,
      err,
      { port: PORT }
    );
  });

  httpServer.on('clientError', (err, socket) => {
    logErrorTrace('CONNECTION_DOWN', 'Low-level HTTP client socket error', err);
    if (socket.writable) {
      socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    }
  });
}

startServer().catch((err) => {
  logErrorTrace(
    isSqliteError(err) ? 'SQLITE_ERROR' : 'CONTAINER_UNRESPONSIVE',
    'Fatal error during server startup',
    err
  );
  process.exit(1);
});
