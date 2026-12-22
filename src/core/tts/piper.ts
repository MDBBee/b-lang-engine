/**
 * Finnish speech, synthesised locally by the bundled Piper voice.
 *
 * Self-hosted on purpose: a listening exercise is replayed constantly, and a per-character
 * cloud voice would bill for every one of those. This costs nothing per use.
 *
 * **Pinned to sherpa-onnx-node 1.x.** v2.0.0 removed the built-in espeak-ng frontend and
 * now requires phonemes to be supplied by an external phonemizer — a Piper model fed
 * plain text there fails with "Failed to convert ... to token IDs". Do not bump the major
 * without adding a phonemizer first.
 *
 * The voice is `fi_FI-harri-medium` (int8), the only Finnish voice Piper publishes: one
 * male speaker, so every line in a dialogue shares it.
 */
import { createRequire } from "node:module"
import { existsSync } from "node:fs"
import { resolve } from "node:path"
import { env } from "../config.js"
import { ttsThreads } from "../runtime-tuning.js"
import { withVoiceSlot } from "./gate.js"

/** 22050 Hz mono — whatever the model reports is what gets encoded. */
type GeneratedAudio = { samples: Float32Array; sampleRate: number }

type OfflineTts = {
  numSpeakers: number
  sampleRate: number
  generateAsync(request: { text: string; sid: number; speed: number }): Promise<GeneratedAudio>
}

const require = createRequire(import.meta.url)

/**
 * Recorded at natural pace. Slowing it down is the browser's job — an audio element's
 * `playbackRate` is free and instant, where baking a slower rate in here would mean a
 * separate recording, and a separate cache entry, for every speed a student wanted.
 */
const SPEAKING_RATE = 1.0

export class TtsError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status = 500,
  ) {
    super(message)
    this.name = "TtsError"
  }
}

function modelDirectory(): string {
  return resolve(process.cwd(), env.TTS_MODEL_DIR)
}

/**
 * The loaded voice, created once and reused.
 *
 * Held as the promise rather than the result so that two requests arriving while the
 * model is still loading share one load instead of starting two — it takes about a
 * second and allocates the whole 21 MB model.
 */
let loading: Promise<OfflineTts> | null = null

function load(): Promise<OfflineTts> {
  if (loading) return loading

  loading = (async () => {
    const dir = modelDirectory()
    const model = resolve(dir, "fi_FI-harri-medium.onnx")
    const tokens = resolve(dir, "tokens.txt")
    const dataDir = resolve(dir, "espeak-ng-data")

    for (const path of [model, tokens, dataDir]) {
      if (!existsSync(path)) {
        throw new TtsError(
          `Finnish voice is not installed: ${path} is missing. Run scripts/fetch-tts-voice.sh.`,
          "TTS_VOICE_MISSING",
        )
      }
    }

    const sherpa = require("sherpa-onnx-node")
    return await sherpa.OfflineTts.createAsync({
      model: {
        vits: { model, tokens, dataDir },
        // See `runtime-tuning.ts`: the voice is cached, so this is read once.
        numThreads: ttsThreads(),
        debug: false,
        provider: "cpu",
      },
      // One sentence at a time keeps peak memory flat; the model joins them anyway.
      maxNumSentences: 1,
    })
  })()

  // A failed load must not be cached, or the first missing-model request would make
  // every later one fail even after the voice is installed.
  loading.catch(() => {
    loading = null
  })

  return loading
}

/** True when the voice files are present, without loading the model. */
export function voiceInstalled(): boolean {
  return existsSync(resolve(modelDirectory(), "fi_FI-harri-medium.onnx"))
}

/**
 * Speaks Finnish text, returning a playable WAV.
 *
 * `generateAsync` runs the model on a worker thread, so a two-second synthesis does not
 * stall every other request on the engine — which `generate` would, being synchronous
 * native work on the event loop.
 */
export async function synthesizeFinnish(text: string): Promise<Buffer> {
  const trimmed = text.trim()
  if (!trimmed) throw new TtsError("Nothing to speak", "TTS_EMPTY_TEXT", 400)

  const tts = await load()
  // Gated, not queued: see `gate.ts`. The load above is outside it on purpose — it is
  // cached for the process, so the first caller would otherwise hold a slot while every
  // later one waits for a model none of them is synthesising with yet.
  const audio = await withVoiceSlot(() =>
    tts.generateAsync({ text: trimmed, sid: 0, speed: SPEAKING_RATE }),
  )

  if (audio.samples.length === 0) {
    throw new TtsError("The voice produced no audio", "TTS_EMPTY_AUDIO")
  }

  return encodeWav(audio.samples, audio.sampleRate)
}

/**
 * Float samples to a 16-bit PCM WAV.
 *
 * Written here rather than via the library's `writeWave`, which only writes to a path:
 * the audio goes straight to S3 and a temporary file on the way would be pure overhead.
 */
function encodeWav(samples: Float32Array, sampleRate: number): Buffer {
  const bytesPerSample = 2
  const dataSize = samples.length * bytesPerSample
  const buffer = Buffer.alloc(44 + dataSize)

  buffer.write("RIFF", 0, "ascii")
  buffer.writeUInt32LE(36 + dataSize, 4)
  buffer.write("WAVE", 8, "ascii")
  buffer.write("fmt ", 12, "ascii")
  buffer.writeUInt32LE(16, 16) // PCM header length
  buffer.writeUInt16LE(1, 20) // PCM
  buffer.writeUInt16LE(1, 22) // mono
  buffer.writeUInt32LE(sampleRate, 24)
  buffer.writeUInt32LE(sampleRate * bytesPerSample, 28) // byte rate
  buffer.writeUInt16LE(bytesPerSample, 32) // block align
  buffer.writeUInt16LE(16, 34) // bits per sample
  buffer.write("data", 36, "ascii")
  buffer.writeUInt32LE(dataSize, 40)

  for (let index = 0; index < samples.length; index += 1) {
    // Clamped before scaling: the model can overshoot 1.0 slightly and a wrapped
    // int16 turns that into a loud click.
    const clamped = Math.max(-1, Math.min(1, samples[index]))
    buffer.writeInt16LE(Math.round(clamped * 32767), 44 + index * bytesPerSample)
  }

  return buffer
}
