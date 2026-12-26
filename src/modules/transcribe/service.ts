import { apiKeyFor, getModelsForApplication } from "../../core/llm/catalogue.js"
import { isDeviceSttModel, isServerSttModel } from "../../core/llm/models.js"
import { readWav } from "../../core/stt/wav.js"
import { STT_SERVICE_OFF_REASON, sttServiceEnabled } from "../../core/services.js"
import { transcribeLocally } from "../../core/stt/orukeet.js"
import { getSttChoice } from "../settings/service.js"

const TRANSCRIBE_URL = "https://openrouter.ai/api/v1/audio/transcriptions"

const DEFAULT_MODEL = "fish-audio/transcribe-2-pro:free"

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

export function audioFormat(contentType: string): string | null {
  return FORMATS[contentType.split(";")[0]!.trim().toLowerCase()] ?? null
}

async function transcribeModel(userId: string): Promise<string> {
  const { sttModel } = await getSttChoice(userId)
  if (sttModel && !isDeviceSttModel(sttModel)) return sttModel
  const models = await getModelsForApplication("audio-stt")
  return models[0]?.value ?? DEFAULT_MODEL
}

export async function transcribeAudio(
  audio: Buffer,
  format: string,
  language: string,
  userId: string,
) {
  const model = await transcribeModel(userId)

  if (isServerSttModel(model)) {
    if (!(await sttServiceEnabled())) {
      throw new TranscribeError(STT_SERVICE_OFF_REASON, "STT_SERVICE_DISABLED", 409)
    }
    if (format !== "wav") {
      throw new TranscribeError(
        `The local transcriber reads WAV and this recording is ${format}.`,
        "TRANSCRIBE_FORMAT_UNSUPPORTED",
        415,
      )
    }
    const { samples, sampleRate } = readWav(audio)
    return { text: spoken(await transcribeLocally(samples, sampleRate)), model }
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

function providerReason(body: string): string | null {
  try {
    const parsed = JSON.parse(body) as { error?: { message?: string } }
    return parsed.error?.message ?? (body.trim() || null)
  } catch {
    return body.trim() || null
  }
}
