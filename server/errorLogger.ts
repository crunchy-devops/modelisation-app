import fs from 'fs';
import os from 'os';
import path from 'path';

export type ErrorTraceCategory =
  | 'SQLITE_ERROR'
  | 'CONNECTION_DOWN'
  | 'CONTAINER_UNRESPONSIVE'
  | 'SERVER_ERROR';

const LOG_DIR = path.resolve(process.cwd(), 'workspace', '.db');
const LOG_FILE = path.join(LOG_DIR, 'error-traces.log');
const MAX_LOG_BYTES = 5 * 1024 * 1024; // 5 MB rotation cap

const SENSITIVE_KEY_RE = /pass|token|secret|auth|cookie|key|credential/i;

function sanitizeContext(context?: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!context) return undefined;
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(context)) {
    if (SENSITIVE_KEY_RE.test(key)) {
      clean[key] = '[REDACTED]';
    } else if (typeof value === 'string' && value.length > 500) {
      clean[key] = `${value.slice(0, 500)}…`;
    } else {
      clean[key] = value;
    }
  }
  return clean;
}

function extractErrorDetails(error: unknown): {
  name: string;
  message: string;
  code?: string | number;
  stack: string;
} {
  if (error instanceof Error) {
    const withCode = error as Error & { code?: string | number; errcode?: number };
    return {
      name: error.name || 'Error',
      message: error.message || 'Unknown error',
      code: withCode.code ?? withCode.errcode,
      stack: error.stack || new Error(error.message).stack || '',
    };
  }
  const fallbackMessage = typeof error === 'string' ? error : JSON.stringify(error);
  return {
    name: 'Error',
    message: fallbackMessage || 'Unknown error',
    stack: new Error(fallbackMessage || 'Trace').stack || '',
  };
}

function appendToTraceFile(line: string): void {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true, mode: 0o700 });
    if (fs.existsSync(LOG_FILE)) {
      const stats = fs.statSync(LOG_FILE);
      if (stats.size > MAX_LOG_BYTES) {
        const rotated = `${LOG_FILE}.1`;
        try {
          fs.renameSync(LOG_FILE, rotated);
        } catch {
          // Ignore rotation failure
        }
      }
    }
    fs.appendFileSync(LOG_FILE, `${line}\n`, { encoding: 'utf8', mode: 0o600 });
  } catch {
    // Never throw from the logger itself if disk is temporarily read-only/unavailable
  }
}

export function isSqliteError(error: unknown): boolean {
  if (!error) return false;
  const err = error as { code?: string | number; errcode?: number; message?: string };
  const code = String(err.code ?? '');
  const msg = String(err.message ?? '');
  return (
    code.startsWith('ERR_SQLITE') ||
    code.startsWith('SQLITE_') ||
    typeof err.errcode === 'number' ||
    /sqlite|database is locked|disk I\/O error|malformed|no such table/i.test(msg)
  );
}

export function logErrorTrace(
  category: ErrorTraceCategory,
  message: string,
  error?: unknown,
  context?: Record<string, unknown>
): void {
  const timestamp = new Date().toISOString();
  const host = os.hostname();
  const pid = process.pid;
  const safeContext = sanitizeContext(context);
  const details = error !== undefined ? extractErrorDetails(error) : {
    name: category,
    message,
    code: undefined,
    stack: new Error(message).stack || '',
  };

  const payload = {
    level: 'ERROR',
    timestamp,
    category,
    host,
    pid,
    message,
    errorName: details.name,
    errorCode: details.code ?? null,
    errorMessage: details.message,
    context: safeContext ?? null,
    stack: details.stack,
  };

  const header = `[${timestamp}] [ERROR_TRACE] [${category}] [host=${host} pid=${pid}] ${message}`;
  const metaLine = safeContext ? `  context=${JSON.stringify(safeContext)}` : '';
  const codePart = details.code !== undefined ? ` (code=${details.code})` : '';
  const errorLine = `  error=${details.name}${codePart}: ${details.message}`;
  const stackBlock = details.stack ? `  trace:\n${details.stack.split('\n').map((l) => `    ${l}`).join('\n')}` : '';

  const formatted = [header, errorLine, metaLine, stackBlock].filter(Boolean).join('\n');
  console.error(formatted);
  appendToTraceFile(JSON.stringify(payload));
}

let handlersInstalled = false;

export function installProcessErrorHandlers(): void {
  if (handlersInstalled) return;
  handlersInstalled = true;

  process.on('unhandledRejection', (reason) => {
    const category: ErrorTraceCategory = isSqliteError(reason) ? 'SQLITE_ERROR' : 'SERVER_ERROR';
    logErrorTrace(category, 'Unhandled promise rejection in server process', reason);
  });

  process.on('uncaughtException', (err) => {
    const category: ErrorTraceCategory = isSqliteError(err) ? 'SQLITE_ERROR' : 'SERVER_ERROR';
    logErrorTrace(category, 'Uncaught exception in server process', err);
  });
}
