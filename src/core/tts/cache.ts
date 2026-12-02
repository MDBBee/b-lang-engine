/**
 * Stored Finnish audio.
 *
 * Synthesis costs nothing per use but takes real CPU time — about ten seconds for a short
 * dialogue — far too long to make a student wait more than once. So a recording is made
 * once, kept in S3, and found again by the key its caller stored.
 *
 * **Why the caller stores the key.** This bucket's credentials have no `s3:ListBucket`,
 * which makes S3 answer 403 rather than 404 for a key that is simply absent — verified
 * for both HEAD and GET. Existence therefore cannot be probed, so whoever owns the audio
 * records its key instead. That is also a round trip faster on every replay.
 */
import { createHash } from "node:crypto"
import { env } from "../config.js"
import { getFileUrl, uploadBuffer } from "../storage/s3.js"
import { synthesizeFinnish, voiceInstalled, TtsError } from "./piper.js"
import { synthesizeOpenRouter } from "./openrouter.js"
import { voiceFormat, voiceVersion, type Voice } from "./voice.js"
import { apiKeyFor } from "../llm/catalogue.js"
import { logDevelopmentEvent } from "../logging.js"

/** How long a playback URL stays valid. Long enough to replay without re-fetching. */
const URL_LIFETIME_SECONDS = 6 * 60 * 60

/**
 * Content-addressed on the text *and* the voice, so the same script read by two voices
 * is two objects. Two questions sharing a script still share one recording.
 *
 * Exported because a caller holding an older key has no other way to tell whether it
 * belongs to the voice in force now: the bucket cannot be listed, so the key has to be
 * recomputed and compared rather than looked up.
 */
export function audioKeyFor(text: string, voice: Voice): string {
  const hash = createHash("sha256").update(`${voiceVersion(voice)}|${text.trim()}`).digest("hex")
  return `${env.AWS_S3_PREFIX}/tts/fi/${hash}.${voiceFormat(voice).extension}`
}

/** Synthesises this text in the given voice, stores it, and returns its key. */
export async function storeFinnishAudio(text: string, voice: Voice): Promise<string> {
  const trimmed = text.trim()
  const key = audioKeyFor(trimmed, voice)
  const { contentType } = voiceFormat(voice)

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

/**
 * The Piper check lives in this branch rather than ahead of it: a server with no voice
 * files installed can still speak through a cloud model, and checking first would have
 * failed that with "the Finnish voice is not installed".
 */
async function synthesize(text: string, voice: Voice): Promise<Buffer> {
  if (voice.provider === "server") {
    if (!voiceInstalled()) {
      throw new TtsError(
        "The local Finnish voice is not installed on the server. Ask an admin to choose another TTS model in Settings.",
        "TTS_VOICE_MISSING",
        503,
      )
    }
    return synthesizeFinnish(text)
  }
  return synthesizeOpenRouter(text, voice.model, voice.label, await apiKeyFor(voice.model))
}

/** A temporary URL the browser can play. */
export function playbackUrl(key: string): Promise<string> {
  return getFileUrl(key, URL_LIFETIME_SECONDS)
}
