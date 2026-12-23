#!/usr/bin/env bash
# Downloads the Whisper model used for local speech recognition.
#
# Optional: the app transcribes through OpenRouter, or in the browser, without it. Run
# this only if an admin is going to select "Local (this server)" for speech conversion.
#
#   bash scripts/fetch-stt-model.sh      (or: pnpm stt:model)
#
# The archive carries both fp32 and int8 weights and only the int8 pair is used, so the
# fp32 copies are deleted after extraction — they are 632 MB that nothing reads.
#
# Budget before running: ~360 MB on disk, and about 1.3 GB of RSS once a transcription
# has actually run. See `src/core/stt/whisper.ts` for the measurements.
set -euo pipefail

MODEL="${STT_MODEL:-sherpa-onnx-whisper-small}"
URL="https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/${MODEL}.tar.bz2"
DEST="$(cd "$(dirname "$0")/.." && pwd)/models"

if [ -f "${DEST}/${MODEL}/small-encoder.int8.onnx" ]; then
  echo "Whisper model already present at ${DEST}/${MODEL}"
  exit 0
fi

echo "Fetching ${MODEL} (639 MB)..."
mkdir -p "$DEST"
curl -fL --progress-bar -o "${DEST}/stt.tar.bz2" "$URL"
tar -xjf "${DEST}/stt.tar.bz2" -C "$DEST"
rm -f "${DEST}/stt.tar.bz2"

# The int8 pair is what `core/stt/whisper.ts` names; the rest is dead weight.
rm -f "${DEST}/${MODEL}/small-encoder.onnx" "${DEST}/${MODEL}/small-decoder.onnx"

echo "Installed ${DEST}/${MODEL}"
