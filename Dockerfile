# syntax=docker/dockerfile:1

# Stage 1: Install all dependencies
FROM node:24-bookworm-slim AS deps
WORKDIR /app
RUN corepack enable && corepack install --global pnpm@12.3.4
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --fetch-timeout=600000

# Stage 2: Build application
FROM deps AS builder
COPY . .
RUN pnpm build

# Stage 3: Install production dependencies only
FROM node:24-bookworm-slim AS prod-deps
WORKDIR /app
RUN corepack enable && corepack install --global pnpm@12.3.4
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    pnpm install --prod --frozen-lockfile --fetch-timeout=600000

# Stage 4: Development
FROM deps AS dev
COPY . .
ENV NODE_ENV=development PORT=3001 HOSTNAME="0.0.0.0"
EXPOSE 3001
CMD ["pnpm", "dev"]

# Stage 5: Production runtime (default)
FROM node:24-bookworm-slim AS prod
WORKDIR /app
ENV NODE_ENV=production PORT=3001 HOSTNAME="0.0.0.0"
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/dist ./dist
COPY --from=builder --chown=node:node /app/package.json ./package.json
COPY --from=builder --chown=node:node /app/corpus2/corpus2 ./corpus2/corpus2
USER node
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=10s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3001/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", "dist/server.js"]
