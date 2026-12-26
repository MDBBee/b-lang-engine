import { TtsError } from "./piper.js"

const SPEECH_URL = "https://openrouter.ai/api/v1/audio/speech"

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
  format: "mp3" | "pcm" = "mp3",
): Promise<{ audio: Buffer; pcm: { rate: number; channels: number } | null }> {
  let response: Response
  try {
    response = await fetch(SPEECH_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        input: text,
        ...(voice ? { voice } : {}),
        response_format: format,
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

  if (format !== "pcm") return { audio, pcm: null }

  const contentType = response.headers.get("content-type") ?? ""
  const rate = Number(/rate=(\d+)/.exec(contentType)?.[1])
  const channels = Number(/channels=(\d+)/.exec(contentType)?.[1] ?? 1)
  if (!rate || !channels) {
    throw failed(label, `it returned PCM without a sample rate (content-type "${contentType}")`)
  }
  return { audio, pcm: { rate, channels } }
}

export function wrapPcmAsWav(pcm: Buffer, rate: number, channels: number): Buffer {
  const header = Buffer.alloc(44)
  const bytesPerSample = 2
  header.write("RIFF", 0, "ascii")
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write("WAVE", 8, "ascii")
  header.write("fmt ", 12, "ascii")
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(channels, 22)
  header.writeUInt32LE(rate, 24)
  header.writeUInt32LE(rate * channels * bytesPerSample, 28)
  header.writeUInt16LE(channels * bytesPerSample, 32)
  header.writeUInt16LE(16, 34)
  header.write("data", 36, "ascii")
  header.writeUInt32LE(pcm.length, 40)

  return Buffer.concat([header, pcm])
}

function providerReason(body: string): string | null {
  try {
    const parsed = JSON.parse(body) as { error?: { message?: string } }
    return parsed.error?.message ?? (body.trim() || null)
  } catch {
    return body.trim() || null
  }
}
