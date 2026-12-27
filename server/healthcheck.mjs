import fs from 'fs';
import os from 'os';
import path from 'path';

const URL_TARGET = 'http://127.0.0.1:3000/api/health';
const LOG_FILE = path.resolve(process.cwd(), 'workspace', '.db', 'error-traces.log');

function writeHealthTrace(category, message, error) {
  const timestamp = new Date().toISOString();
  const host = os.hostname();
  const errMsg = error instanceof Error ? error.message : String(error || message);
  const stack = error instanceof Error && error.stack ? error.stack : new Error(message).stack || '';

  const line = `[${timestamp}] [ERROR_TRACE] [${category}] [host=${host} pid=${process.pid}] ${message} :: ${errMsg}`;
  console.error(`${line}\n${stack}`);

  try {
    const payload = JSON.stringify({
      level: 'ERROR',
      timestamp,
      category,
      host,
      pid: process.pid,
      message,
      errorMessage: errMsg,
      context: { probe: URL_TARGET },
      stack,
    });
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true, mode: 0o700 });
    fs.appendFileSync(LOG_FILE, `${payload}\n`, { encoding: 'utf8', mode: 0o600 });
  } catch {
    // Ignore disk write failure in healthcheck
  }
}

try {
  const res = await fetch(URL_TARGET, { signal: AbortSignal.timeout(4000) });
  if (!res.ok) {
    let bodyText = '';
    try {
      bodyText = await res.text();
    } catch {
      bodyText = '';
    }
    const category = bodyText.toLowerCase().includes('sqlite') ? 'SQLITE_ERROR' : 'CONTAINER_UNRESPONSIVE';
    writeHealthTrace(
      category,
      `Healthcheck failed with HTTP ${res.status}`,
      new Error(bodyText || `HTTP ${res.status}`)
    );
    process.exit(1);
  }
  process.exit(0);
} catch (err) {
  writeHealthTrace(
    'CONTAINER_UNRESPONSIVE',
    'Container modelisation-app is not responding on http://127.0.0.1:3000/api/health',
    err
  );
  process.exit(1);
}
