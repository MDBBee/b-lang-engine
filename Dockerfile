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

# Stage 3: model weights - the Finnish TTS voice and the OCR model
#
# Fetched here rather than committed. Each download is pinned to one release *and*
# verified against a sha256, because both upstreams publish to a mutable path - the
# `tts-models` tag can be re-uploaded, and a package republished - so without the
# checksum a changed artefact would land in the image unnoticed.
#
# The voice bundle carries its own espeak-ng phoneme data, which the Piper model requires.
# The OCR model is shipped so extraction needs no egress and writes no cache; see
# `core/extract/liteparse.ts`, which reads it from LITEPARSE_MODEL_DIR.
#
# OCRia-nano (~78 MB) is pulled by the parser's own CLI rather than curled, because the
# pull also fetches the ONNX Runtime the model is executed with and verifies the package;
# `models.list().complete` is what the app checks at boot. The model version is pinned for
# the same reason the two downloads above carry checksums. The weights are licensed
# separately from the Apache-2.0 parser and are free only below the thresholds the pull
# prints - read that notice before publishing this image anywhere.
FROM node:26-trixie-slim AS tts-voice
ARG TTS_VOICE=vits-piper-fi_FI-harri-medium-int8
ARG TTS_VOICE_SHA256=b69b4c4465787dd4b9778d16b812ed7577a4051551cd87b88e0762309499c3c5
ARG LITEPARSE_VERSION=2.23.0
ARG OCRIA_MODEL=ocria-nano@1.5.0
ARG OCRIA_SHA256=004ac75d959026411c13bd92d24faf09b52d8d0867827f2dff6d34bb0bb82f67
WORKDIR /voice
RUN apt-get update \
    && apt-get install -y --no-install-recommends curl bzip2 ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && curl -fsSL -o voice.tar.bz2 \
      "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/${TTS_VOICE}.tar.bz2" \
    && echo "${TTS_VOICE_SHA256}  voice.tar.bz2" | sha256sum -c - \
    && tar -xjf voice.tar.bz2 \
    && rm voice.tar.bz2

# Separate layer: the model is ~78 MB and the voice above is ~30 MB, so a change
# to either pin does not re-fetch the other. LITEPARSE_MODEL_DIR must name the directory
# that *directly contains* `ocria-nano/` - verified: one level up, or the model directory
# itself, both make `models.list()` return nothing - and it is needed for the pull as well
# as at runtime, or the model lands in root's HOME and is not in the copied tree.
#
# The tree checksum keeps the discipline the two downloads above have, since a version pin
# alone trusts whatever that version resolves to today. It is a hash of the sorted
# per-file hashes, and it is **platform-specific**: the pull also fetches the ONNX Runtime
# into `ocria-nano/runtime/`, which is `libonnxruntime.so` here and a `.dll` on Windows -
# so recompute it inside a Linux image, never on a developer machine.
# A mismatch is not necessarily tampering: the pull fetches the ONNX Runtime alongside the
# weights, so a new runtime release changes the tree while the model pin does not. The
# build prints the hash it got, so updating OCRIA_SHA256 is a deliberate one-line change.
RUN LITEPARSE_MODEL_DIR=/voice/liteparse \
    npx -y -p "@llamaindex/liteparse@${LITEPARSE_VERSION}" lit models pull "${OCRIA_MODEL}" \
    && test -d "/voice/liteparse/${OCRIA_MODEL%@*}" \
    && got="$(cd /voice/liteparse && find . -type f | sort | xargs sha256sum | sha256sum | cut -d' ' -f1)" \
    && echo "pulled model tree sha256: ${got}" \
    && { [ "${got}" = "${OCRIA_SHA256}" ] \
         || { echo "does not match the pinned OCRIA_SHA256=${OCRIA_SHA256}"; exit 1; }; }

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
ENV NODE_ENV=development PORT=3001 HOSTNAME="0.0.0.0" \
    LITEPARSE_MODEL_DIR=/app/models/liteparse
EXPOSE 3001
CMD ["pnpm", "dev"]

# Stage 6: Production runtime (default)
FROM node:26-trixie-slim AS prod
WORKDIR /app
ENV NODE_ENV=production PORT=3001 HOSTNAME="0.0.0.0" \
    LITEPARSE_MODEL_DIR=/app/models/liteparse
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
