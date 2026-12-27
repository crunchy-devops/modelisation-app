#!/bin/sh
set -e

# Ensure all workspace directories (including hidden .auth and .db) exist and are writable by non-root user node
mkdir -p /app/workspace/modelisation/current /app/workspace/.auth /app/workspace/.db/backups
chown -R node:node /app/workspace
chmod -R u+rwX /app/workspace
chmod 700 /app/workspace/.auth /app/workspace/.db /app/workspace/.db/backups

exec gosu node "$@"
