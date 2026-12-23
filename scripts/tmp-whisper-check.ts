/**
 * Proves local Whisper transcription against Piper's own Finnish voice.
 *
 * A closed loop with no browser and no recording: Piper says a Finnish sentence, Whisper
 * reads it back. Run before trusting anything about `core/stt/whisper.ts`.
 *
 *   pnpm tsx scripts/tmp-whisper-check.ts
 *
 * It answers the four questions that decide the design, and prints each:
 *   1. Does it transcribe Finnish at all, and how long does loading and decoding take?
 *   2. Can the language be set per request, or is it fixed in the recognizer config?
 *   3. What happens past Whisper's 30-second window, since recordings may run to 60?
 *   4. Does sherpa resample 22050 Hz itself, or must LinearResampler do it?
 */
import { createRequire } from "node:module"
import { existsSync } from "node:fs"
import { resolve } from "node:path"
import { synthesizeFinnish } from "../src/core/tts/piper.js"

const require = createRequire(import.meta.url)
const DIR = resolve(process.cwd(), process.env.STT_MODEL_DIR ?? "models/sherpa-onnx-whisper-small")

const FINNISH = "Hyvää päivää. Minä asun Helsingissä ja opiskelen suomen kieltä."

function mb(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(0)} MB`
}

function rss(): string {
  return mb(process.memoryUsage().rss)
}

/** A WAV's samples, by walking its chunks rather than assuming a 44-byte header. */
function readWav(buffer: Buffer): { samples: Float32Array; sampleRate: number } {
  const sampleRate = buffer.readUInt32LE(24)
  let offset = 12
  while (offset < buffer.length - 8) {
    const id = buffer.toString("ascii", offset, offset + 4)
    const size = buffer.readUInt32LE(offset + 4)
    if (id === "data") {
      const count = Math.floor(size / 2)
      const samples = new Float32Array(count)
      for (let i = 0; i < count; i += 1) {
        samples[i] = buffer.readInt16LE(offset + 8 + i * 2) / 32768
      }
      return { samples, sampleRate }
    }
    offset += 8 + size + (size % 2)
  }
  throw new Error("no data chunk")
}

async function main() {
  const encoder = resolve(DIR, "small-encoder.int8.onnx")
  const decoder = resolve(DIR, "small-decoder.int8.onnx")
  const tokens = resolve(DIR, "small-tokens.txt")

  for (const path of [encoder, decoder, tokens]) {
    if (!existsSync(path)) throw new Error(`missing ${path}`)
  }

  console.log(`rss before anything: ${rss()}`)

  console.log(`\nsynthesising with Piper: "${FINNISH}"`)
  const wav = await synthesizeFinnish(FINNISH)
  const { samples, sampleRate } = readWav(wav)
  console.log(
    `  ${samples.length} samples at ${sampleRate} Hz = ${(samples.length / sampleRate).toFixed(2)}s`,
  )
  console.log(`  rss after Piper: ${rss()}`)

  const sherpa = require("sherpa-onnx-node")

  const loadStart = Date.now()
  const recognizer = await sherpa.OfflineRecognizer.createAsync({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      whisper: { encoder, decoder, language: "fi", task: "transcribe" },
      tokens,
      numThreads: 2,
      provider: "cpu",
      debug: false,
    },
  })
  console.log(`\nrecognizer loaded in ${Date.now() - loadStart}ms, rss ${rss()}`)

  // 1 + 4: Finnish, at Piper's own 22050 Hz, so sherpa's own resampling is under test.
  const decodeStart = Date.now()
  const stream = recognizer.createStream()
  stream.acceptWaveform({ samples, sampleRate })
  const result = await recognizer.decodeAsync(stream)
  console.log(`\n[1] 22050 Hz in ${Date.now() - decodeStart}ms -> ${JSON.stringify(result.text)}`)
  console.log(`    rss after first decode: ${rss()}`)

  // 4: the same audio resampled to 16k by hand, to see whether it reads better.
  const resampler = new sherpa.LinearResampler(sampleRate, 16000)
  const at16k = resampler.flush(samples)
  const stream16 = recognizer.createStream()
  stream16.acceptWaveform({ samples: at16k, sampleRate: 16000 })
  const result16 = await recognizer.decodeAsync(stream16)
  console.log(`[4] resampled to 16000 Hz -> ${JSON.stringify(result16.text)}`)

  // 2: can one recognizer serve both languages?
  const english = recognizer.createStream()
  english.setOption("language", "en")
  english.acceptWaveform({ samples: at16k, sampleRate: 16000 })
  const asEnglish = await recognizer.decodeAsync(english)
  console.log(
    `\n[2] same clip with setOption("language","en") -> ${JSON.stringify(asEnglish.text)}`,
  )
  console.log(`    differs from Finnish read: ${asEnglish.text !== result16.text}`)

  // 3: past the 30-second window. Piper reading a long passage is the cheapest way there.
  const longText = Array(8).fill(FINNISH).join(" ")
  const longWav = await synthesizeFinnish(longText)
  const long = readWav(longWav)
  console.log(`\n[3] ${(long.samples.length / long.sampleRate).toFixed(1)}s clip`)
  const longStart = Date.now()
  const longStream = recognizer.createStream()
  longStream.acceptWaveform(long)
  const longResult = await recognizer.decodeAsync(longStream)
  console.log(`    decoded in ${Date.now() - longStart}ms`)
  console.log(`    -> ${JSON.stringify(longResult.text)}`)
  console.log(
    `    said the sentence ${(longResult.text.match(/Helsing/gi) ?? []).length} of 8 times`,
  )

  console.log(`\nrss at end: ${rss()}`)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
