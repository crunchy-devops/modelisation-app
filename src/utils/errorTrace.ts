export type ClientTraceCategory =
  | 'CONNECTION_DOWN'
  | 'CONTAINER_UNRESPONSIVE'
  | 'SQLITE_ERROR';

export function logClientErrorTrace(
  category: ClientTraceCategory,
  message: string,
  error?: unknown,
  context?: Record<string, unknown>
): void {
  const timestamp = new Date().toISOString();
  const err = error instanceof Error ? error : new Error(String(error ?? message));
  console.error(
    `[${timestamp}] [ERROR_TRACE] [${category}] ${message}`,
    {
      ...context,
      online: typeof navigator !== 'undefined' ? navigator.onLine : true,
      errorName: err.name,
      errorMessage: err.message,
      stack: err.stack,
    }
  );
}

export async function tracedFetch(
  input: string,
  init?: RequestInit & { timeoutMs?: number }
): Promise<Response> {
  const timeoutMs = init?.timeoutMs ?? 15000;
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), timeoutMs);

  const method = init?.method || 'GET';
  const startedAt = Date.now();

  try {
    const mergedHeaders = new Headers(init?.headers || {});
    if (!mergedHeaders.has('X-Requested-With')) {
      mergedHeaders.set('X-Requested-With', 'XMLHttpRequest');
    }
    const res = await fetch(input, {
      credentials: init?.credentials ?? 'include',
      ...init,
      headers: mergedHeaders,
      signal: init?.signal ?? controller.signal,
    });

    if (res.status === 502 || res.status === 503 || res.status === 504) {
      let detail = '';
      try {
        detail = await res.clone().text();
      } catch {
        detail = '';
      }
      const isSqlite = /sqlite/i.test(detail);
      const category: ClientTraceCategory = isSqlite
        ? 'SQLITE_ERROR'
        : res.status === 504
          ? 'CONTAINER_UNRESPONSIVE'
          : 'CONNECTION_DOWN';
      logClientErrorTrace(
        category,
        `HTTP ${res.status} on ${method} ${input}`,
        new Error(detail || `HTTP ${res.status}`),
        { method, endpoint: input, status: res.status, durationMs: Date.now() - startedAt }
      );
    }

    return res;
  } catch (err) {
    const isAbort = err instanceof DOMException && err.name === 'AbortError';
    const isOffline = typeof navigator !== 'undefined' && !navigator.onLine;
    const category: ClientTraceCategory = isAbort
      ? 'CONTAINER_UNRESPONSIVE'
      : 'CONNECTION_DOWN';

    logClientErrorTrace(
      category,
      isAbort
        ? `Request timed out after ${timeoutMs}ms (${method} ${input}) — container or server not responding`
        : isOffline
          ? `Browser network offline (${method} ${input})`
          : `Server connection down or unreachable (${method} ${input})`,
      err,
      { method, endpoint: input, timeoutMs, durationMs: Date.now() - startedAt }
    );

    if (isAbort) {
      throw new Error('Le serveur ou le conteneur ne répond pas (délai dépassé).');
    }
    throw new Error('Connexion interrompue : le serveur est injoignable.');
  } finally {
    window.clearTimeout(timeoutId);
  }
}
