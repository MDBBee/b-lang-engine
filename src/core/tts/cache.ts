import { createHash } from "node:crypto"
import { env } from "../config.js"
import { getFileUrl, objectExists, uploadBuffer } from "../storage/s3.js"
import { synthesizeFinnish, voiceInstalled, TtsError } from "./piper.js"
import { synthesizeOpenRouter, wrapPcmAsWav } from "./openrouter.js"
import { voiceFormat, voiceVersion, type Voice } from "./voice.js"
import { assignVoices, speakerTurns } from "./turns.js"
import { apiKeyFor } from "../llm/catalogue.js"
import { logDevelopmentEvent } from "../logging.js"

const URL_LIFETIME_SECONDS = 6 * 60 * 60

export function audioKeyFor(text: string, voice: Voice): string {
  const hash = createHash("sha256")
    .update(`${voiceVersion(voice)}|${text.trim()}`)
    .digest("hex")
  return `${env.AWS_S3_PREFIX}/tts/fi/${hash}.${voiceFormat(voice).extension}`
}

export function testAudioKeyFor(sessionId: string, text: string, voice: Voice): string {
  const hash = createHash("sha256")
    .update(`${voiceVersion(voice)}|${text.trim()}`)
    .digest("hex")
  return `${env.AWS_S3_PREFIX}/tts/tests/${sessionId}/${hash}.${voiceFormat(voice).extension}`
}

export function isTestOwnedAudio(key: string): boolean {
  return key.startsWith(`${env.AWS_S3_PREFIX}/tts/tests/`)
}

async function alreadyStored(key: string): Promise<boolean> {
  try {
    return (await objectExists(key)).exists
  } catch {
    return false
  }
}

const inFlight = new Map<string, Promise<string>>()

export function storeFinnishAudio(text: string, voice: Voice, atKey?: string): Promise<string> {
  const trimmed = text.trim()
  const key = atKey ?? audioKeyFor(trimmed, voice)

  const started = inFlight.get(key)
  if (started) {
    logDevelopmentEvent("tts.joined_in_flight", {
      provider: voice.provider,
      characters: trimmed.length,
    })
    return started
  }

  const run = synthesizeAndStore(trimmed, key, voice).finally(() => inFlight.delete(key))
  inFlight.set(key, run)
  return run
}

async function synthesizeAndStore(trimmed: string, key: string, voice: Voice): Promise<string> {
  const { contentType } = voiceFormat(voice)

  if (await alreadyStored(key)) {
    logDevelopmentEvent("tts.cache_hit", { provider: voice.provider, characters: trimmed.length })
    return key
  }

  const startedAt = Date.now()
  const audio = await synthesize(trimmed, voice)
  await uploadBuffer(key, audio, contentType)

  logDevelopmentEvent("tts.synthesised", {
    provider: voice.provider,
    model: voice.provider === "openrouter" ? voice.model : "piper",
    characters: trimmed.length,
    bytes: audio.length,
    durationMs: Date.now() - startedAt,
  })

  return key
}

async function synthesize(text: string, voice: Voice): Promise<Buffer> {
  if (voice.provider === "server") {
    if (!voiceInstalled()) {
      throw new TtsError(
        "The local Finnish voice is not installed on the server. Ask an admin to choose another TTS model in Settings.",
        "TTS_VOICE_MISSING",
        503,
      )
    }
    return synthesizeFinnish(
      speakerTurns(text)
        .map((turn) => turn.text)
        .join(" "),
    )
  }

  const apiKey = await apiKeyFor(voice.model)
  const turns = assignVoices(speakerTurns(text), voice.voices)

  const clips: Buffer[] = []
  let pcm: { rate: number; channels: number } | null = null

  for (const turn of turns) {
    const result = await synthesizeOpenRouter(
      turn.text,
      voice.model,
      voice.label,
      apiKey,
      turn.voice,
      voice.format,
    )
    clips.push(result.audio)
    pcm ??= result.pcm
  }

  if (!clips.length) throw new TtsError("Nothing to speak", "TTS_EMPTY_TEXT", 400)

  const joined = clips.length === 1 ? clips[0] : Buffer.concat(clips)
  return pcm ? wrapPcmAsWav(joined, pcm.rate, pcm.channels) : joined
}

export function playbackUrl(key: string): Promise<string> {
  return getFileUrl(key, URL_LIFETIME_SECONDS)
}
