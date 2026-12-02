/**
 * Finnish speech from an OpenRouter voice.
 *
 * Mirrors the request `core/llm/verify.ts` already probes with, so a model the admin
 * verified is called the same way it was tested. `voice` is omitted deliberately:
 * OpenRouter's per-model TTS metadata is unreliable and declares no voices for either
 * catalogue model, so there is no id to send and the provider's default is used.
 *
 * Every failure becomes one actionable error rather than a silent fall back to Piper. A
 * model that cannot speak is a setting the admin has to change, and quietly playing a
 * different voice than the one chosen is what made the old setting meaningless. Formats
 * are not negotiated: a model that refuses mp3 (HeyGen answers "Supported: pcm") reports
 * that reason and is rejected, because raw PCM carries no sample rate and guessing one
 * produces audio at the wrong pitch.
 */
import { TtsError } from "./piper.js"

const SPEECH_URL = "https://openrouter.ai/api/v1/audio/speech"

/** Enough of the provider's complaint to act on, without pasting a whole HTML page. */
const REASON_LIMIT = 120

function failed(label: string, reason: string): TtsError {
  return new TtsError(
    `${label} could not speak this: ${reason.slice(0, REASON_LIMIT)}. Try again, or ask an admin to choose another TTS model in Settings.`,
    "TTS_PROVIDER_FAILED",
    502,
  )
}

export async function synthesizeOpenRouter(
  text: string,
  model: string,
  label: string,
  apiKey: string,
  voice?: string | null,
): Promise<Buffer> {
  let response: Response
  try {
    response = await fetch(SPEECH_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        input: text,
        // Omitted when unset: an empty string is rejected as an invalid voice id.
        ...(voice ? { voice } : {}),
        response_format: "mp3",
      }),
    })
  } catch (error) {
    throw failed(label, error instanceof Error ? error.message : "the request did not complete")
  }

  if (!response.ok) {
    const body = await response.text().catch(() => "")
    throw failed(label, providerReason(body) ?? `HTTP ${response.status}`)
  }

  const audio = Buffer.from(await response.arrayBuffer())
  if (!audio.length) throw failed(label, "it returned no audio")
  return audio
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
