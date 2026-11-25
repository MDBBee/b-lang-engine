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

# Stage 3: Finnish TTS voice for listening questions
# Fetched here rather than committed: 21 MB of model weights, pinned to one release.
# The bundle carries its own espeak-ng phoneme data, which the Piper model requires.
FROM node:24-bookworm-slim AS tts-voice
ARG TTS_VOICE=vits-piper-fi_FI-harri-medium-int8
WORKDIR /voice
RUN apt-get update \
    && apt-get install -y --no-install-recommends curl bzip2 ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && curl -fsSL -o voice.tar.bz2 \
      "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/${TTS_VOICE}.tar.bz2" \
    && tar -xjf voice.tar.bz2 \
    && rm voice.tar.bz2

# Stage 4: Install production dependencies only
FROM node:24-bookworm-slim AS prod-deps
WORKDIR /app
RUN corepack enable && corepack install --global pnpm@12.3.4
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    pnpm install --prod --frozen-lockfile --fetch-timeout=600000

# Stage 5: Development
FROM deps AS dev
COPY . .
COPY --from=tts-voice /voice ./models
ENV NODE_ENV=development PORT=3001 HOSTNAME="0.0.0.0"
EXPOSE 3001
CMD ["pnpm", "dev"]

# Stage 6: Production runtime (default)
FROM node:24-bookworm-slim AS prod
WORKDIR /app
ENV NODE_ENV=production PORT=3001 HOSTNAME="0.0.0.0"
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/dist ./dist
COPY --from=builder --chown=node:node /app/package.json ./package.json
COPY --from=builder --chown=node:node /app/corpus2/corpus2 ./corpus2/corpus2
COPY --from=tts-voice --chown=node:node /voice ./models
USER node
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=10s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3001/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", "dist/server.js"]
