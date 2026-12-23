/**
 * Does the bundled Whisper detect the language on its own, and does it say which?
 *
 * The one unknown behind the microphone's AUTO option. Two things have to be true:
 * an empty `language` must mean detect rather than default, and the result must name
 * what it detected — otherwise AUTO cannot be clamped to Finnish and English.
 *
 *   pnpm tsx scripts/tmp-whisper-auto.ts
 */
import { createRequire } from "node:module"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { synthesizeFinnish } from "../src/core/tts/piper.js"
import { readWav } from "../src/core/stt/wav.js"
import { ttsThreads } from "../src/core/runtime-tuning.js"

const require = createRequire(import.meta.url)
const dir = resolve(process.cwd(), "models/sherpa-onnx-whisper-small")

function configFor(language: string) {
  return {
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      whisper: {
        encoder: resolve(dir, "small-encoder.int8.onnx"),
        decoder: resolve(dir, "small-decoder.int8.onnx"),
        language,
        task: "transcribe",
      },
      tokens: resolve(dir, "small-tokens.txt"),
      numThreads: ttsThreads(),
      provider: "cpu",
      debug: false,
    },
  }
}

async function main() {
  const sherpa = require("sherpa-onnx-node")
  // Built with an empty language: if that is not detection, the Finnish clip comes back
  // as English, which is the whole question.
  const recognizer = await sherpa.OfflineRecognizer.createAsync(configFor(""))

  const finnish = readWav(
    await synthesizeFinnish("Hyvää huomenta, haluaisin ostaa kaksi lippua Turkuun."),
  )
  const english = readWav(readFileSync(resolve(dir, "test_wavs/0.wav")))

  for (const [label, clip] of [
    ["finnish", finnish],
    ["english", english],
  ] as const) {
    const started = Date.now()
    const stream = recognizer.createStream()
    stream.acceptWaveform({ samples: clip.samples, sampleRate: clip.sampleRate })
    const result = await recognizer.decodeAsync(stream)
    console.log(`\n--- ${label} (${Date.now() - started}ms) ---`)
    console.log(`lang field: ${JSON.stringify(result.lang)}`)
    console.log(`text:       ${JSON.stringify(result.text)}`)
    console.log(`keys:       ${Object.keys(result).join(", ")}`)
  }

  // The production path: the same function `modules/transcribe/service.ts` calls, which
  // must also survive switching language between calls on one shared recognizer.
  const { transcribeLocally, AUTO_LANGUAGE } = await import("../src/core/stt/whisper.js")
  for (const language of [AUTO_LANGUAGE, "fi", AUTO_LANGUAGE, "en"]) {
    const text = await transcribeLocally(finnish.samples, finnish.sampleRate, language)
    console.log(`\ntranscribeLocally(${language}) -> ${JSON.stringify(text)}`)
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
