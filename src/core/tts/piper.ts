import { createRequire } from "node:module"
import { existsSync } from "node:fs"
import { resolve } from "node:path"
import { env } from "../config.js"
import { ttsThreads } from "../runtime-tuning.js"
import { withVoiceSlot } from "./gate.js"

type GeneratedAudio = { samples: Float32Array; sampleRate: number }

type OfflineTts = {
  numSpeakers: number
  sampleRate: number
  generateAsync(request: { text: string; sid: number; speed: number }): Promise<GeneratedAudio>
}

const require = createRequire(import.meta.url)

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
        numThreads: ttsThreads(),
        debug: false,
        provider: "cpu",
      },
      maxNumSentences: 1,
    })
  })()

  loading.catch(() => {
    loading = null
  })

  return loading
}

export function voiceInstalled(): boolean {
  return existsSync(resolve(modelDirectory(), "fi_FI-harri-medium.onnx"))
}

export async function synthesizeFinnish(text: string): Promise<Buffer> {
  const trimmed = text.trim()
  if (!trimmed) throw new TtsError("Nothing to speak", "TTS_EMPTY_TEXT", 400)

  const tts = await load()
  const audio = await withVoiceSlot(() =>
    tts.generateAsync({ text: trimmed, sid: 0, speed: SPEAKING_RATE }),
  )

  if (audio.samples.length === 0) {
    throw new TtsError("The voice produced no audio", "TTS_EMPTY_AUDIO")
  }

  return encodeWav(audio.samples, audio.sampleRate)
}

function encodeWav(samples: Float32Array, sampleRate: number): Buffer {
  const bytesPerSample = 2
  const dataSize = samples.length * bytesPerSample
  const buffer = Buffer.alloc(44 + dataSize)

  buffer.write("RIFF", 0, "ascii")
  buffer.writeUInt32LE(36 + dataSize, 4)
  buffer.write("WAVE", 8, "ascii")
  buffer.write("fmt ", 12, "ascii")
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(sampleRate, 24)
  buffer.writeUInt32LE(sampleRate * bytesPerSample, 28)
  buffer.writeUInt16LE(bytesPerSample, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write("data", 36, "ascii")
  buffer.writeUInt32LE(dataSize, 40)

  for (let index = 0; index < samples.length; index += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[index]))
    buffer.writeInt16LE(Math.round(clamped * 32767), 44 + index * bytesPerSample)
  }

  return buffer
}
