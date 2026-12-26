import { createRequire } from "node:module"
import { existsSync } from "node:fs"
import { resolve } from "node:path"
import { env } from "../config.js"
import { ttsThreads } from "../runtime-tuning.js"
import { STT_SERVICE_OFF_REASON, sttServiceEnabled } from "../services.js"
import { withSttSlot } from "./gate.js"

export const MAX_SECONDS = 65

type Recognizer = {
  createStream(): Stream
  decodeAsync(stream: Stream): Promise<{ text?: string }>
}

type Stream = { acceptWaveform(audio: { samples: Float32Array; sampleRate: number }): void }

const require = createRequire(import.meta.url)

export class SttError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status = 500,
  ) {
    super(message)
    this.name = "SttError"
  }
}

function modelDirectory(): string {
  return resolve(process.cwd(), env.STT_MODEL_DIR)
}

function paths() {
  const dir = modelDirectory()
  return {
    encoder: resolve(dir, "encoder.int8.onnx"),
    decoder: resolve(dir, "decoder.int8.onnx"),
    joiner: resolve(dir, "joiner.int8.onnx"),
    tokens: resolve(dir, "tokens.txt"),
  }
}

export function sttInstalled(): boolean {
  return existsSync(paths().encoder)
}

export function forgetSttModel(): void {
  loading = null
}

let loading: Promise<Recognizer> | null = null

function load(): Promise<Recognizer> {
  if (loading) return loading

  loading = (async () => {
    const { encoder, decoder, joiner, tokens } = paths()

    for (const path of [encoder, decoder, joiner, tokens]) {
      if (!existsSync(path)) {
        throw new SttError(
          `The local transcription model is not installed: ${path} is missing. Run scripts/fetch-stt-model.sh.`,
          "STT_MODEL_MISSING",
          503,
        )
      }
    }

    const sherpa = require("sherpa-onnx-node")
    return (await sherpa.OfflineRecognizer.createAsync({
      modelConfig: {
        transducer: { encoder, decoder, joiner },
        tokens,
        modelType: "nemo_transducer",
        numThreads: ttsThreads(),
        provider: "cpu",
        debug: false,
      },
    })) as Recognizer
  })()

  loading.catch(() => {
    loading = null
  })

  return loading
}

export async function transcribeLocally(
  samples: Float32Array,
  sampleRate: number,
): Promise<string> {
  if (samples.length === 0) {
    throw new SttError("The recording was empty.", "TRANSCRIBE_NO_AUDIO", 400)
  }

  if (!(await sttServiceEnabled())) {
    throw new SttError(STT_SERVICE_OFF_REASON, "STT_SERVICE_DISABLED", 409)
  }

  const seconds = samples.length / sampleRate
  if (seconds > MAX_SECONDS) {
    throw new SttError(
      `The recording is ${Math.round(seconds)}s and this transcriber reads ${MAX_SECONDS}s.`,
      "TRANSCRIBE_TOO_LONG",
      413,
    )
  }

  const recognizer = await load()

  return withSttSlot(async () => {
    const stream = recognizer.createStream()
    stream.acceptWaveform({ samples, sampleRate })
    const { text } = await recognizer.decodeAsync(stream)
    return text ?? ""
  })
}
