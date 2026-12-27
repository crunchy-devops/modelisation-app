#!/bin/sh
set -e

# Ensure the mounted /app/workspace volume is writable by the non-root node user
mkdir -p /app/workspace
chown -R node:node /app/workspace

exec gosu node "$@"
