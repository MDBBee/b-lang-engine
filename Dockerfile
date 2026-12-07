# syntax=docker/dockerfile:1

# Stage 1: Install all dependencies
FROM node:26-trixie-slim AS deps
WORKDIR /app
RUN npm install -g pnpm@12.3.4
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --fetch-timeout=600000

# Stage 2: Build application
FROM deps AS builder
COPY . .
RUN pnpm build

# Stage 3: model weights - the Finnish TTS voice, and the Tesseract model OCR reads
#
# Fetched here rather than committed: ~30 MB in total. Each download is pinned to one
# release *and* verified against a sha256, because both upstreams publish to a mutable
# path - the `tts-models` tag can be re-uploaded, and a CDN path republished - so
# without the checksum a changed artefact would land in the image unnoticed.
#
# The voice bundle carries its own espeak-ng phoneme data, which the Piper model requires.
# The OCR model is shipped so extraction needs no egress and writes no cache; see
# `core/ocr/tesseract.ts`, which reads it from OCR_LANG_PATH.
FROM node:26-trixie-slim AS tts-voice
ARG TTS_VOICE=vits-piper-fi_FI-harri-medium-int8
ARG TTS_VOICE_SHA256=b69b4c4465787dd4b9778d16b812ed7577a4051551cd87b88e0762309499c3c5
ARG OCR_LANG=fin
ARG OCR_LANG_SHA256=3dce0c9f4d0ebea467d167fb62c3eed2da0927c6ea16a2c25c62ddafd26d1bd0
WORKDIR /voice
RUN apt-get update \
    && apt-get install -y --no-install-recommends curl bzip2 ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && curl -fsSL -o voice.tar.bz2 \
      "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/${TTS_VOICE}.tar.bz2" \
    && echo "${TTS_VOICE_SHA256}  voice.tar.bz2" | sha256sum -c - \
    && tar -xjf voice.tar.bz2 \
    && rm voice.tar.bz2 \
    && mkdir -p tessdata \
    && curl -fsSL -o "tessdata/${OCR_LANG}.traineddata.gz" \
      "https://cdn.jsdelivr.net/npm/@tesseract.js-data/${OCR_LANG}/4.0.0/${OCR_LANG}.traineddata.gz" \
    && echo "${OCR_LANG_SHA256}  tessdata/${OCR_LANG}.traineddata.gz" | sha256sum -c -

# Stage 4: Install production dependencies only
FROM node:26-trixie-slim AS prod-deps
WORKDIR /app
RUN npm install -g pnpm@12.3.4
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    pnpm install --prod --frozen-lockfile --fetch-timeout=600000

# Stage 5: Development
FROM deps AS dev
COPY . .
COPY --from=tts-voice /voice ./models
ENV NODE_ENV=development PORT=3001 HOSTNAME="0.0.0.0" OCR_LANG_PATH=/app/models/tessdata
EXPOSE 3001
CMD ["pnpm", "dev"]

# Stage 6: Production runtime (default)
FROM node:26-trixie-slim AS prod
WORKDIR /app
ENV NODE_ENV=production PORT=3001 HOSTNAME="0.0.0.0" OCR_LANG_PATH=/app/models/tessdata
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
