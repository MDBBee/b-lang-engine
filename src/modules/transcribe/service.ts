/**
 * Speech to text, for the browsers Apple will not let transcribe on their own.
 *
 * The Web Speech API is the app's primary dictation path and costs nothing, but Apple
 * exposes `webkitSpeechRecognition` in third-party iOS browsers while withholding the
 * recognition service behind it — Chrome and Firefox on iPhone raise
 * `service-not-allowed` before any permission prompt, and no setting on either side
 * changes that. `getUserMedia` *is* open to them (since iOS 14.3), so those browsers
 * record the audio and this transcribes it.
 *
 * It is therefore a fallback, not a replacement: every browser that can recognise speech
 * itself keeps doing so, free and with live partial text.
 */
import { apiKeyFor, getModelsForApplication } from "../../core/llm/catalogue.js"
import { isDeviceSttModel, isServerSttModel, SERVER_STT_MODEL } from "../../core/llm/models.js"
import { readWav } from "../../core/stt/wav.js"
import { AUTO_LANGUAGE, transcribeLocally } from "../../core/stt/whisper.js"
import { getSttChoice } from "../settings/service.js"

const TRANSCRIBE_URL = "https://openrouter.ai/api/v1/audio/transcriptions"

/** Used when no `audio-stt` row is in the catalogue, so the feature works unconfigured. */
const DEFAULT_MODEL = "fish-audio/transcribe-2-pro:free"

/** Enough of the provider's complaint to act on, without pasting a whole HTML page. */
const REASON_LIMIT = 120

export class TranscribeError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status = 500,
  ) {
    super(message)
    this.name = "TranscribeError"
  }
}

/**
 * What the browser recorded, as the format string OpenRouter names.
 *
 * The formats are not negotiable and not guessed: iOS WebKit records `audio/mp4`, Chrome
 * and Firefox record `audio/webm` or `audio/ogg`, and OpenRouter's transcription endpoint
 * accepts all of them, which is why nothing transcodes on the way to a cloud model.
 *
 * The **local** model is the exception and reads WAV alone, so the browser converts for
 * that one — the engine has no Opus or AAC decoder and adding ffmpeg to the image to get
 * one would cost more than the conversion does.
 */
const FORMATS: Record<string, string> = {
  "audio/mp4": "m4a",
  "audio/m4a": "m4a",
  "audio/x-m4a": "m4a",
  "audio/aac": "aac",
  "audio/webm": "webm",
  "audio/ogg": "ogg",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/wave": "wav",
  "audio/mpeg": "mp3",
  "audio/flac": "flac",
}

/** The format string for a recording's content type, ignoring its codec parameters. */
export function audioFormat(contentType: string): string | null {
  return FORMATS[contentType.split(";")[0]!.trim().toLowerCase()] ?? null
}

/**
 * The model that transcribes.
 *
 * `getSttChoice` first — an admin's own pick from the gear if they made one, otherwise the
 * tier's (`app_settings.sttModel`, set in Model Placement) — then the catalogue's first
 * `audio-stt` row, then `DEFAULT_MODEL` so the feature works with nothing configured at
 * all. Probe state is not consulted: `verify.ts` tests a model with chat inference, which
 * a transcription model fails by being one.
 *
 * Resolved through that one function rather than `getUserSettings`, so the model the gear
 * shows as ticked is always the model that transcribes.
 *
 * The answer may be `SERVER_STT_MODEL`, which `transcribeAudio` routes to this engine
 * instead of to OpenRouter. **The model decides that, not the provider** — the gear's
 * "Your browser" row keeps whichever model is saved, so a browser that cannot recognise
 * speech itself falls back to exactly the model an admin chose for it.
 */
async function transcribeModel(userId: string): Promise<string> {
  const { sttModel } = await getSttChoice(userId)
  // `browser` is a choice, not a model: it says the browser recognises speech itself, and
  // this route is only ever reached when it could not. So it falls through to the
  // catalogue exactly as an unset choice does — which is what keeps a browser that cannot
  // transcribe working rather than answering with a model id no provider knows.
  if (sttModel && !isDeviceSttModel(sttModel)) return sttModel
  const models = await getModelsForApplication("audio-stt")
  return models[0]?.value ?? DEFAULT_MODEL
}

/** Finnish text for a recording, or one actionable error. */
export async function transcribeAudio(
  audio: Buffer,
  format: string,
  language: string,
  userId: string,
) {
  // **Detection overrides the app-wide choice, and only for this one recording.** The
  // gear is a setting for everybody; AUTO is a preference the speaker expressed where
  // they were speaking, and the engine's own Whisper is the only thing that can honour
  // it. So a pro who picks it is transcribed locally even where the app is set to the
  // browser or to a cloud model, and nobody else's dictation changes.
  const model = language === AUTO_LANGUAGE ? SERVER_STT_MODEL : await transcribeModel(userId)

  if (isServerSttModel(model)) {
    // Opus and AAC cannot reach the recognizer: Node has no decoder for either and sherpa
    // reads only WAV, so the browser converts before it uploads — see
    // `b-lang-view/lib/audio-dictation.ts`, which reads the same choice from the same
    // store. This is the backstop for a client that did not.
    if (format !== "wav") {
      throw new TranscribeError(
        `The local transcriber reads WAV and this recording is ${format}.`,
        "TRANSCRIBE_FORMAT_UNSUPPORTED",
        415,
      )
    }
    const { samples, sampleRate } = readWav(audio)
    return { text: spoken(await transcribeLocally(samples, sampleRate, language)), model }
  }

  const apiKey = await apiKeyFor(model)

  let response: Response
  try {
    response = await fetch(TRANSCRIBE_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        input_audio: { data: audio.toString("base64"), format },
        language,
      }),
    })
  } catch (error) {
    throw failed(error instanceof Error ? error.message : "the request did not complete")
  }

  if (!response.ok) {
    const body = await response.text().catch(() => "")
    throw failed(providerReason(body) ?? `HTTP ${response.status}`)
  }

  const { text } = (await response.json()) as { text?: string }
  return { text: spoken(text ?? ""), model }
}

/**
 * The words alone.
 *
 * Measured, not anticipated: `fish-audio/transcribe-2-pro` prefixes its transcript with a
 * speaker tag — `<|speaker:0|> Hyvää päivää.` — which would otherwise be typed into the
 * student's answer. Any `<|...|>` control token goes, since a second speaker would be
 * tagged the same way mid-text.
 */
export function spoken(text: string): string {
  return text
    .replace(/<\|[^|]*\|>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

function failed(reason: string): TranscribeError {
  return new TranscribeError(
    `The recording could not be transcribed: ${reason.slice(0, REASON_LIMIT)}.`,
    "TRANSCRIBE_FAILED",
    502,
  )
}

/** OpenRouter reports errors as `{ error: { message } }`; fall back to the raw body. */
function providerReason(body: string): string | null {
  try {
    const parsed = JSON.parse(body) as { error?: { message?: string } }
    return parsed.error?.message ?? (body.trim() || null)
  } catch {
    return body.trim() || null
  }
}
