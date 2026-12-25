#!/usr/bin/env bash
# Downloads the Orukeet model used for local speech recognition.
#
# Optional: the app transcribes through OpenRouter, or in the browser, without it. Run
# this only if an admin is going to select "Local (this server)" for speech conversion.
#
#   bash scripts/fetch-stt-model.sh      (or: pnpm stt:model)
#
# Budget before running: 487 MB to download and 641 MB on disk, and about 1.4 GB of RSS
# once a transcription has actually run. See `src/core/stt/orukeet.ts` for the
# measurements, and `RESOURCES.md` at the project root for how it sits beside the OCR and
# voice models in one process.
#
# The weights are CC BY-SA 4.0 and credit is required, so `LICENSE-WEIGHTS` and
# `NOTICE.md` come out of the archive beside them - do not prune them.
#
# Pinned to a revision rather than `main`: a model that silently changes under a running
# deployment is the one thing a checksum cannot warn about after the fact. The checksum is
# the archive hash published in the model card.
set -euo pipefail

MODEL="${STT_MODEL:-sherpa-onnx-orukeet-v0.1.0-int8}"
REVISION="${STT_MODEL_REVISION:-55a984d46f68323301837194ce647c702f55facc}"
SHA256="f9191f30178cc9122ce2f023bf9fefafc822028307b0efa4caff645ba3fe8d0a"
URL="https://huggingface.co/oruk/orukeet/resolve/${REVISION}/onnx/${MODEL}.tar.bz2"
DEST="$(cd "$(dirname "$0")/.." && pwd)/models"

if [ -f "${DEST}/${MODEL}/encoder.int8.onnx" ]; then
  echo "Orukeet model already present at ${DEST}/${MODEL}"
  exit 0
fi

echo "Fetching ${MODEL} (487 MB)..."
mkdir -p "$DEST"
curl -fL --progress-bar -o "${DEST}/stt.tar.bz2" "$URL"
echo "${SHA256}  ${DEST}/stt.tar.bz2" | sha256sum -c -
tar -xjf "${DEST}/stt.tar.bz2" -C "$DEST"
rm -f "${DEST}/stt.tar.bz2"

echo "Installed ${DEST}/${MODEL}"
