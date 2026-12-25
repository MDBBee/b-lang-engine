/**
 * Finnish speech to text, recognised locally by the bundled Orukeet model.
 *
 * The companion to `tts/piper.ts`, on the same `sherpa-onnx-node` the voice already runs
 * on — no second runtime, no new dependency. It exists because the free cloud
 * transcription models are poor at Finnish: measured, `fish-audio/transcribe-2-pro:free`
 * returns `ä` and `ö` wrong, and a model told the language is still a model that never
 * learned it.
 *
 * **This is not the default and nothing selects it.** The browser's own
 * `SpeechRecognition` is free and shows words as they are spoken, which this cannot; how
 * the two compare on accuracy has not been measured. This serves the browsers Apple will
 * not let transcribe, and an admin who would rather not send recordings to a provider at
 * all.
 *
 * **A bundled Whisper small sat here until 2026-12-23 and was deleted** for costing
 * ~1.3 GB of RSS while reading a 30-second window at most, with nothing in the app able
 * to split a longer recording. Orukeet replaces it because it clears that second
 * objection — measured, it reads a full 60 seconds, which is all `MAX_MS` allows — while
 * costing the same memory. That cost is the whole of the decision, so the model still
 * loads lazily and nothing selects it by default.
 *
 * Measured 2026-12-25 on a 12-core machine with 2 threads (`scripts/tmp-stt-check.ts`):
 *
 * - **~1.4 GB RSS** once a decode has run — about 700 MB to load and another ~660 MB of
 *   arena on the first decode. **This is the whole cost of the feature.**
 * - ~7s to transcribe a 60s recording and ~4s for a 7s one, so most of it is fixed cost
 *   rather than per-second. The worst event-loop delay over both was **34ms**, which is
 *   what `decodeAsync` buys — the synchronous `decode` would stall the API instead.
 * - 18 words wrong per 100 on read Finnish, against 44 for the Whisper turbo build; most
 *   of its errors are foreign names and split compounds, and only 4 letters in 100 are
 *   wrong. See `RESOURCES.md` at the project root.
 *
 * The weights are **CC BY-SA 4.0** and credit is required — `LICENSE-WEIGHTS` and
 * `NOTICE.md` ship beside them in the model directory for that reason.
 */
import { createRequire } from "node:module"
import { existsSync } from "node:fs"
import { resolve } from "node:path"
import { env } from "../config.js"
import { ttsThreads } from "../runtime-tuning.js"

/**
 * The longest recording accepted, a little over the 60 seconds `MAX_MS` lets the browser
 * send so a full-length answer is never refused for arriving a fraction long.
 *
 * Unlike the Whisper model this replaced, nothing here truncates: a transducer reads
 * whatever it is given. The bound is memory — the arena grows with the audio — so it is
 * a refusal rather than a silent trim.
 */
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

/** True when the weights are present, without loading ~700 MB to find out. */
export function sttInstalled(): boolean {
  return existsSync(paths().encoder)
}

/**
 * The loaded recognizer, held as the promise so two callers share one load.
 *
 * **Lazy on purpose.** Loading costs about 700 MB, and most deployments will leave this
 * switched off — an engine that paid for it at boot would lose that memory even where no
 * admin ever selects it.
 */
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
        // Named, because sherpa infers nothing from the file names: these are NeMo
        // transducer weights and any other `modelType` loads them as the wrong graph.
        modelType: "nemo_transducer",
        // Shared with Piper deliberately: both are CPU-bound native work on the same box,
        // and one number is easier to reason about than two that must not add up past the
        // core count.
        numThreads: ttsThreads(),
        provider: "cpu",
        debug: false,
      },
    })) as Recognizer
  })()

  // A failed load must not be cached, or one missing-model request would fail every
  // later one even after the model is installed. The Piper precedent.
  loading.catch(() => {
    loading = null
  })

  return loading
}

/**
 * One transcription at a time, for the whole process.
 *
 * **Memory**: a second concurrent decode would claim another arena on an instance already
 * holding 1.4 GB. The Whisper model this replaced had a second reason — its language was
 * a property of the recognizer, so concurrent callers raced over one setting — which is
 * gone here, since this model is multilingual and takes no language at all.
 *
 * A chain rather than a counting gate: with one slot the queue *is* the chain, and the
 * `tts/gate.ts` hand-off dance buys nothing at a limit of one.
 */
let queue: Promise<unknown> = Promise.resolve()

function serially<T>(work: () => Promise<T>): Promise<T> {
  // Chained off a swallowed copy, so one rejection does not fail every later caller.
  const result = queue.then(work, work)
  queue = result.catch(() => {})
  return result
}

/**
 * Finnish text for a recording's samples.
 *
 * `sampleRate` is whatever the browser decoded at: sherpa resamples to 16 kHz itself, and
 * asking WebKit for 16 kHz is the one thing it refuses. See `wav.ts`.
 */
export async function transcribeLocally(
  samples: Float32Array,
  sampleRate: number,
): Promise<string> {
  if (samples.length === 0) {
    throw new SttError("The recording was empty.", "TRANSCRIBE_NO_AUDIO", 400)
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

  return serially(async () => {
    const stream = recognizer.createStream()
    stream.acceptWaveform({ samples, sampleRate })
    const { text } = await recognizer.decodeAsync(stream)
    return text ?? ""
  })
}
