/**
 * Finnish speech to text, recognised locally by the bundled Whisper model.
 *
 * The companion to `tts/piper.ts`, on the same `sherpa-onnx-node` the voice already runs
 * on — no second runtime, no new dependency. It exists because the free cloud
 * transcription models are poor at Finnish: measured, `fish-audio/transcribe-2-pro:free`
 * returns `ä` and `ö` wrong, and a model told the language is still a model that never
 * learned it.
 *
 * **This is not the primary path and should not become one.** The browser's own
 * `SpeechRecognition` is better and free and shows words as they are spoken; this serves
 * the browsers Apple will not let transcribe, and an admin who would rather not send
 * recordings to a provider at all.
 *
 * Measured on whisper-small int8 (see `scripts/tmp-whisper-check.ts`):
 *
 * - **~1.3 GB RSS** once a decode has run — about 400 MB to load and another ~800 MB of
 *   arena on first decode, then flat (1291 → 1292 MB over eight decodes, so no leak).
 *   **This is the whole cost of the feature** and the reason it loads lazily.
 * - ~2.8s to transcribe a 5s clip, ~6s for 25s, on a 12-core machine with 2 threads.
 * - Finnish is good but not perfect on synthetic speech: `nimeni` came back as
 *   `Nimen on`. Diacritics are right, which is the thing the cloud model got wrong.
 */
import { createRequire } from "node:module"
import { existsSync } from "node:fs"
import { resolve } from "node:path"
import { env } from "../config.js"
import { ttsThreads } from "../runtime-tuning.js"

/** Whisper's own window. Longer audio is silently truncated, so callers must not send it. */
export const MAX_SECONDS = 30

/**
 * The language value meaning "work it out from the audio".
 *
 * Whisper's own detection, reached by configuring **no** language at all. It is the one
 * mechanism in the app that can do this: the browser's `SpeechRecognition` takes a single
 * BCP-47 tag and reports nothing about what it heard, so AUTO always records and sends
 * the audio here however the app-wide gear is set.
 */
export const AUTO_LANGUAGE = "auto"

/**
 * What AUTO is allowed to come back as.
 *
 * The app teaches Finnish to English speakers and offers nothing else, so a third
 * language is a mis-detection rather than a discovery — a short or accented clip is read
 * as Estonian or Swedish often enough to matter. Anything outside this list is read again
 * as Finnish, which is the default everywhere else too.
 */
const AUTO_LANGUAGES = ["fi", "en"]

type Recognizer = {
  createStream(): Stream
  setConfig(config: unknown): void
  decodeAsync(stream: Stream): Promise<{ text?: string; lang?: string }>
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
    encoder: resolve(dir, "small-encoder.int8.onnx"),
    decoder: resolve(dir, "small-decoder.int8.onnx"),
    tokens: resolve(dir, "small-tokens.txt"),
  }
}

/** True when the weights are present, without loading ~400 MB to find out. */
export function whisperInstalled(): boolean {
  return existsSync(paths().encoder)
}

/** The language the loaded recognizer is currently configured for. */
let language = ""

/**
 * The loaded recognizer, held as the promise so two callers share one load.
 *
 * **Lazy on purpose.** Loading costs about 400 MB, and most deployments will leave this
 * switched off — an engine that paid for it at boot would lose that memory even where no
 * admin ever selects it.
 */
let loading: Promise<Recognizer> | null = null

function load(forLanguage: string): Promise<Recognizer> {
  if (loading) return loading

  loading = (async () => {
    const { encoder, decoder, tokens } = paths()

    for (const path of [encoder, decoder, tokens]) {
      if (!existsSync(path)) {
        throw new SttError(
          `The local transcription model is not installed: ${path} is missing. Run scripts/fetch-stt-model.sh.`,
          "STT_MODEL_MISSING",
          503,
        )
      }
    }

    const sherpa = require("sherpa-onnx-node")
    language = forLanguage
    return (await sherpa.OfflineRecognizer.createAsync(configFor(forLanguage))) as Recognizer
  })()

  // A failed load must not be cached, or one missing-model request would fail every
  // later one even after the model is installed. The Piper precedent.
  loading.catch(() => {
    loading = null
  })

  return loading
}

function configFor(forLanguage: string) {
  const { encoder, decoder, tokens } = paths()
  return {
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      // An empty language is what turns detection on — measured, with
      // `scripts/tmp-whisper-auto.ts`: Piper's Finnish came back `lang: "fi"` and the
      // model's English sample `lang: "en"`, both transcribed correctly.
      whisper: {
        encoder,
        decoder,
        language: forLanguage === AUTO_LANGUAGE ? "" : forLanguage,
        task: "transcribe",
      },
      tokens,
      // Shared with Piper deliberately: both are CPU-bound native work on the same box,
      // and one number is easier to reason about than two that must not add up past the
      // core count.
      numThreads: ttsThreads(),
      provider: "cpu",
      debug: false,
    },
  }
}

/**
 * One transcription at a time, for the whole process.
 *
 * Two reasons, and either alone would be enough. **Memory**: a second concurrent decode
 * would claim another arena on an instance already holding 1.3 GB. **Correctness**: the
 * language is a property of the *recognizer*, not of a stream — `setOption("language",…)`
 * on a stream was measured to do nothing at all, while `setConfig` works and costs 0ms —
 * so two requests in different languages would otherwise race over one shared setting and
 * the second would silently read the first one's language.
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
 * Finnish (or English) text for a recording's samples.
 *
 * `sampleRate` is whatever the browser decoded at: sherpa resamples to 16 kHz itself, and
 * asking WebKit for 16 kHz is the one thing it refuses. See `wav.ts`.
 */
export async function transcribeLocally(
  samples: Float32Array,
  sampleRate: number,
  wantedLanguage: string,
): Promise<string> {
  if (samples.length === 0) {
    throw new SttError("The recording was empty.", "TRANSCRIBE_NO_AUDIO", 400)
  }

  const seconds = samples.length / sampleRate
  if (seconds > MAX_SECONDS) {
    // Refused rather than trimmed: sherpa keeps the first 30 seconds and discards the
    // rest with only a line on stderr, so a long answer would come back quietly
    // half-transcribed and look like the model simply stopping mid-sentence.
    throw new SttError(
      `The local model transcribes up to ${MAX_SECONDS} seconds and this recording is ${seconds.toFixed(0)}.`,
      "TRANSCRIBE_TOO_LONG",
      413,
    )
  }

  const recognizer = await load(wantedLanguage)

  return serially(async () => {
    const decode = async (forLanguage: string) => {
      if (language !== forLanguage) {
        recognizer.setConfig(configFor(forLanguage))
        language = forLanguage
      }
      const stream = recognizer.createStream()
      stream.acceptWaveform({ samples, sampleRate })
      return await recognizer.decodeAsync(stream)
    }

    const result = await decode(wantedLanguage)
    if (wantedLanguage !== AUTO_LANGUAGE || AUTO_LANGUAGES.includes(result.lang ?? "")) {
      return (result.text ?? "").trim()
    }

    // Read again rather than returned as it stands: a clip detected as some third
    // language was decoded *as* that language, so its text is the wrong words, not
    // merely the right words under a wrong label. The second pass is inside the same
    // serial block, so the config swap cannot race another request.
    return ((await decode("fi")).text ?? "").trim()
  })
}
