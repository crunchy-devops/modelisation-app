FROM node:22-bookworm-slim

# Git is required by server/gitArchive.ts for local version history and git diff
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates \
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

RUN npm run build \
  && mkdir -p /app/workspace \
  && chown -R node:node /app

USER node

ENV NODE_ENV=production
ENV PORT=3000

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/auth/status').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["./node_modules/.bin/tsx", "server.ts"]
