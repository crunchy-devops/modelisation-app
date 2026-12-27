#!/bin/sh
set -e

log_trace() {
  ts="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "[$ts] [ERROR_TRACE] [CONTAINER_UNRESPONSIVE] [host=$(hostname)] $1" >&2
}

# Ensure all workspace directories (including hidden .auth and .db) exist and are writable by non-root user node
if ! mkdir -p /app/workspace/modelisation/current /app/workspace/.auth /app/workspace/.db/backups; then
  log_trace "Failed to create required workspace directories under /app/workspace"
  exit 1
fi

if ! chown -R node:node /app/workspace || ! chmod -R u+rwX /app/workspace; then
  log_trace "Failed to apply ownership/permissions on /app/workspace (check host SELinux :Z or volume permissions)"
  exit 1
fi

chmod 700 /app/workspace/.auth /app/workspace/.db /app/workspace/.db/backups || true

exec gosu node "$@"
