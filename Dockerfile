FROM node:22-bookworm-slim

# Git is required by server/gitArchive.ts; gosu drops privileges cleanly after fixing mounted volume permissions
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates gosu \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install dependencies (including devDependencies for Vite build and tsx runtime)
COPY package.json ./
RUN npm install --include=dev

# Copy application source and compile the React + Vite frontend
COPY index.html tsconfig.json vite.config.ts server.ts metadata.json ./
COPY src ./src
COPY server ./server
COPY deploy ./deploy
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

RUN npm run build \
  && chmod +x /usr/local/bin/docker-entrypoint.sh \
  && mkdir -p /app/workspace \
  && chown -R node:node /app

ENV NODE_ENV=production
ENV PORT=3000

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/auth/status').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["./node_modules/.bin/tsx", "server.ts"]
