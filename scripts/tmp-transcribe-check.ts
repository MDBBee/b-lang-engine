/**
 * Proves the transcription path end to end without a phone.
 *
 * Piper speaks a Finnish sentence locally, and that WAV goes to the same
 * `transcribeAudio` the route calls. If the text comes back recognisably Finnish, the
 * model, the key, the format string and the request shape are all right — which is
 * everything the route does beyond reading a header.
 *
 *   pnpm tsx scripts/tmp-transcribe-check.ts
 *
 * Costs one transcription call. The default model is a `:free` one.
 */
import { synthesizeFinnish, voiceInstalled } from "../src/core/tts/piper.js"
import { audioFormat, transcribeAudio } from "../src/modules/transcribe/service.js"

const SENTENCE = "Hyvää päivää. Minä opiskelen suomen kieltä ja asun Helsingissä."

async function main() {
  console.log("format mapping:")
  for (const type of [
    "audio/mp4;codecs=mp4a.40.2",
    "audio/webm;codecs=opus",
    "audio/ogg",
    "text/plain",
  ]) {
    console.log(`  ${type} -> ${audioFormat(type) ?? "(refused)"}`)
  }

  if (!voiceInstalled()) {
    console.log("\nPiper voice not installed; skipping the round trip.")
    return
  }

  console.log(`\nspeaking: ${SENTENCE}`)
  const started = Date.now()
  const wav = await synthesizeFinnish(SENTENCE)
  console.log(`spoke ${wav.length} bytes in ${Date.now() - started}ms`)

  const at = Date.now()
  const { text, model } = await transcribeAudio(wav, "wav", "fi")
  console.log(`\nmodel: ${model}`)
  console.log(`heard back in ${Date.now() - at}ms: ${text || "(nothing)"}`)
}

await main()
