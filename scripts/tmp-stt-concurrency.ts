/**
 * What two transcriptions at once actually cost, and whether they are even correct.
 *
 * `core/stt/gate.ts` raised the limit from the hard-coded one of the old promise chain to
 * a configurable default of 2, so two decodes now share one recognizer for the first time.
 * Two questions follow from that and neither is answerable by a unit test: whether the
 * transcripts are still right, and how much memory the second slot costs.
 *
 *   pnpm tsx scripts/tmp-stt-concurrency.ts
 *
 * Transcribes two different passages serially, then the same two together, and prints
 * both transcripts and the peak resident memory after each stage. A difference between a
 * serial transcript and its concurrent copy means 2 is not safe on a shared recognizer.
 */
import { createRequire } from "node:module"
import { resolve } from "node:path"
import { readWav } from "../src/core/stt/wav.js"
import { transcribeLocally, sttInstalled } from "../src/core/stt/orukeet.js"
import { sttGateState, setSttSlots } from "../src/core/stt/gate.js"
import { env } from "../src/core/config.js"

const require = createRequire(import.meta.url)
const sherpa = require("sherpa-onnx-node")

/** Peak resident memory so far, in MB. */
const peak = () => Math.round(process.resourceUsage().maxRSS / 1024)

/**
 * Pass `--long` to repeat each passage until it is near the 65-second ceiling.
 *
 * Worth both runs: the decode arena grows with the audio, so the memory a second slot
 * costs on a one-sentence dictation is not what it costs on a full-length one.
 */
const REPEATS = process.argv.includes("--long") ? 9 : 1

const PASSAGES = [
  "Hyvää päivää. Minä opiskelen suomen kieltä ja haluan ajaa taksia Helsingissä.",
  "Anteeksi, missä on rautatieasema? Matka maksaa kaksikymmentä euroa.",
].map((text) => Array.from({ length: REPEATS }, () => text).join(" "))

/** A WAV's samples, built the way the view's encoder would. */
function speak(tts: { generate(input: unknown): { samples: Float32Array; sampleRate: number } }) {
  return PASSAGES.map((text) => {
    const { samples, sampleRate } = tts.generate({ text, sid: 0, speed: 1.0 })
    const header = Buffer.alloc(44)
    header.write("RIFF", 0)
    header.writeUInt32LE(36 + samples.length * 2, 4)
    header.write("WAVEfmt ", 8)
    header.writeUInt32LE(16, 16)
    header.writeUInt16LE(1, 20)
    header.writeUInt16LE(1, 22)
    header.writeUInt32LE(sampleRate, 24)
    header.writeUInt32LE(sampleRate * 2, 28)
    header.writeUInt16LE(2, 32)
    header.writeUInt16LE(16, 34)
    header.write("data", 36)
    header.writeUInt32LE(samples.length * 2, 40)
    const pcm = Buffer.alloc(samples.length * 2)
    samples.forEach((sample, index) => {
      pcm.writeInt16LE(Math.max(-1, Math.min(1, sample)) * 32767, index * 2)
    })
    return readWav(Buffer.concat([header, pcm]))
  })
}

async function main() {
  if (!sttInstalled()) {
    console.error(`No model in ${env.STT_MODEL_DIR}. Run scripts/fetch-stt-model.sh.`)
    process.exit(1)
  }

  const voice = resolve(process.cwd(), env.TTS_MODEL_DIR)
  const tts = new sherpa.OfflineTts({
    model: {
      vits: {
        model: resolve(voice, "fi_FI-harri-medium.onnx"),
        tokens: resolve(voice, "tokens.txt"),
        dataDir: resolve(voice, "espeak-ng-data"),
      },
      numThreads: 2,
      debug: false,
      provider: "cpu",
    },
  })

  const recordings = speak(tts)
  console.log(
    `Spoken: ${recordings.map((r) => (r.samples.length / r.sampleRate).toFixed(1)).join("s, ")}s`,
  )

  setSttSlots(1)
  const serialStart = Date.now()
  const serial: string[] = []
  for (const { samples, sampleRate } of recordings) {
    serial.push(await transcribeLocally(samples, sampleRate))
  }
  const serialPeak = peak()
  console.log(`\nSerial (${Date.now() - serialStart}ms, peak ${serialPeak} MB)`)
  serial.forEach((text) => console.log(`  ${text}`))

  setSttSlots(2)
  const bothStart = Date.now()
  const both = await Promise.all([
    transcribeLocally(recordings[0]!.samples, recordings[0]!.sampleRate),
    transcribeLocally(recordings[1]!.samples, recordings[1]!.sampleRate),
  ])
  const bothPeak = peak()
  console.log(
    `\nTwo at once (${Date.now() - bothStart}ms, peak ${bothPeak} MB, +${bothPeak - serialPeak} MB)`,
  )
  both.forEach((text) => console.log(`  ${text}`))

  const same = both.every((text, index) => text === serial[index])
  console.log(`\nTranscripts identical to serial: ${same ? "yes" : "NO — 2 is not safe"}`)
  console.log(`Gate afterwards: ${JSON.stringify(sttGateState())}`)
}

void main()
