# syntax=docker/dockerfile:1

FROM node:26-trixie-slim AS base
WORKDIR /app
RUN npm install -g pnpm@12.30.1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

FROM base AS deps
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --fetch-timeout=600000

FROM base AS prod-deps
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    pnpm install --prod --frozen-lockfile --fetch-timeout=600000

FROM deps AS builder
COPY . .
RUN pnpm build

# Finnish voice and OCR model. Both are pinned by checksum because the upstream files can change.
FROM node:26-trixie-slim AS models
ARG TTS_VOICE=vits-piper-fi_FI-harri-medium-int8
ARG TTS_VOICE_SHA256=b69b4c4465787dd4b9778d16b812ed7577a4051551cd87b88e0762309499c3c5
ARG LITEPARSE_VERSION=2.23.0
ARG OCRIA_MODEL=ocria-nano@1.5.0
ARG OCRIA_SHA256=004ac75d959026411c13bd92d24faf09b52d8d0867827f2dff6d34bb0bb82f67
WORKDIR /models
RUN apt-get update \
    && apt-get install -y --no-install-recommends curl bzip2 ca-certificates
RUN curl -fsSL -o voice.tar.bz2 \
      "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/${TTS_VOICE}.tar.bz2" \
    && echo "${TTS_VOICE_SHA256}  voice.tar.bz2" | sha256sum -c - \
    && tar -xjf voice.tar.bz2 \
    && rm voice.tar.bz2

# The OCR weights are free only below the revenue limits this command prints: read them
# before publishing the image. To update, set OCRIA_SHA256 to the hash the build prints.
RUN LITEPARSE_MODEL_DIR=/models/liteparse \
      npx -y -p "@llamaindex/liteparse@${LITEPARSE_VERSION}" lit models pull "${OCRIA_MODEL}"
RUN cd liteparse \
    && hash="$(find . -type f | sort | xargs sha256sum | sha256sum | cut -d' ' -f1)" \
    && echo "OCR model sha256: ${hash}" \
    && test "${hash}" = "${OCRIA_SHA256}"

FROM deps AS dev
ENV NODE_ENV=development LITEPARSE_MODEL_DIR=/app/models/liteparse
COPY . .
COPY --from=models /models ./models
EXPOSE 3001
CMD ["pnpm", "dev"]

FROM node:26-trixie-slim AS prod
WORKDIR /app
ENV NODE_ENV=production PORT=3001 LITEPARSE_MODEL_DIR=/app/models/liteparse
COPY --from=models --chown=node:node /models ./models
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node package.json ./
COPY --chown=node:node corpus2/corpus2 ./corpus2/corpus2
COPY --from=builder --chown=node:node /app/dist ./dist
USER node
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=10s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3001/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", "dist/server.js"]
