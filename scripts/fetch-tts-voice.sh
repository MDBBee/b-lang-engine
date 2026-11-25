#!/usr/bin/env bash
# Downloads the Finnish Piper voice used for listening questions.
#
# The voice is 21 MB of model weights, so it is not committed. Run this once after
# cloning; the Docker image fetches the same bundle itself in its own build stage.
#
#   bash scripts/fetch-tts-voice.sh      (or: pnpm tts:voice)
#
# The bundle includes the espeak-ng phoneme data that the model needs, so nothing else
# has to be installed.
set -euo pipefail

VOICE="${TTS_VOICE:-vits-piper-fi_FI-harri-medium-int8}"
URL="https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/${VOICE}.tar.bz2"
DEST="$(cd "$(dirname "$0")/.." && pwd)/models"

if [ -f "${DEST}/${VOICE}/fi_FI-harri-medium.onnx" ]; then
  echo "Finnish voice already present at ${DEST}/${VOICE}"
  exit 0
fi

echo "Fetching ${VOICE}..."
mkdir -p "$DEST"
curl -fL --progress-bar -o "${DEST}/voice.tar.bz2" "$URL"
tar -xjf "${DEST}/voice.tar.bz2" -C "$DEST"
rm -f "${DEST}/voice.tar.bz2"

echo "Installed ${DEST}/${VOICE}"
