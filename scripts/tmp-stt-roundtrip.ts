/**
 * The real local transcription path, end to end, with no browser and no network.
 *
 * Piper speaks Finnish, the WAV goes through `core/stt/wav.ts` exactly as an upload
 * would, and `core/stt/whisper.ts` reads it back — the same two modules
 * `modules/transcribe/service.ts` calls. Proves the production code, where
 * `tmp-whisper-check.ts` proved the model.
 *
 *   pnpm tsx scripts/tmp-stt-roundtrip.ts
 */
import { synthesizeFinnish } from "../src/core/tts/piper.js"
import { readWav, WavError } from "../src/core/stt/wav.js"
import { transcribeLocally, whisperInstalled, MAX_SECONDS } from "../src/core/stt/whisper.js"

const rss = () => `${(process.memoryUsage().rss / 1024 / 1024).toFixed(0)} MB`

async function main() {
  console.log(`whisperInstalled(): ${whisperInstalled()}`)
  if (!whisperInstalled()) throw new Error("run pnpm stt:model first")

  const wav = await synthesizeFinnish("Hyvää huomenta, haluaisin ostaa kaksi lippua Turkuun.")
  const { samples, sampleRate } = readWav(wav)
  console.log(`\nreadWav: ${samples.length} samples at ${sampleRate} Hz`)

  console.log(`rss before load: ${rss()}`)
  const started = Date.now()
  console.log(`fi -> ${await transcribeLocally(samples, sampleRate, "fi")}`)
  console.log(`   ${Date.now() - started}ms, rss ${rss()}`)

  // The language switch the gear's FI/EN toggle relies on, on one shared recognizer.
  const started2 = Date.now()
  console.log(`en -> ${await transcribeLocally(samples, sampleRate, "en")}`)
  console.log(`   ${Date.now() - started2}ms, rss ${rss()}`)

  // Two at once: the serial queue must not let them interleave their language.
  const [a, b] = await Promise.all([
    transcribeLocally(samples, sampleRate, "fi"),
    transcribeLocally(samples, sampleRate, "fi"),
  ])
  console.log(`\nconcurrent pair identical: ${a === b}`)
  console.log(`  -> ${a}`)

  // The guard that stops a long answer coming back quietly half-transcribed.
  const tooLong = new Float32Array(sampleRate * (MAX_SECONDS + 5))
  await transcribeLocally(tooLong, sampleRate, "fi").then(
    () => console.log("\nover-length guard: FAILED, it was accepted"),
    (error) => console.log(`\nover-length guard: ${error.code} - ${error.message}`),
  )

  // A non-WAV body reaching the reader.
  try {
    readWav(Buffer.from("not audio at all, just some bytes"))
    console.log("bad-input guard: FAILED")
  } catch (error) {
    console.log(`bad-input guard: ${(error as WavError).code}`)
  }

  console.log(`\nrss at end: ${rss()}`)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
