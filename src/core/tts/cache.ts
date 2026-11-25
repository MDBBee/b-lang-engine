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
import { synthesizeFinnish } from "./piper.js"
import { logDevelopmentEvent } from "../logging.js"

/**
 * Bumped when the voice or the speaking rate changes, so recordings made by an older
 * voice are not served alongside new ones that sound different.
 */
const VOICE_VERSION = "fi-harri-medium-int8-r1.0"

/** How long a playback URL stays valid. Long enough to replay without re-fetching. */
const URL_LIFETIME_SECONDS = 6 * 60 * 60

/**
 * Content-addressed: the same Finnish text always lands on the same object, so two
 * questions that share a script share one recording instead of storing it twice.
 */
function audioKey(text: string): string {
  const hash = createHash("sha256").update(`${VOICE_VERSION}|${text}`).digest("hex")
  return `${env.AWS_S3_PREFIX}/tts/fi/${hash}.wav`
}

/** Synthesises this text, stores the WAV, and returns the key to remember it by. */
export async function storeFinnishAudio(text: string): Promise<string> {
  const trimmed = text.trim()
  const key = audioKey(trimmed)

  const startedAt = Date.now()
  const wav = await synthesizeFinnish(trimmed)
  await uploadBuffer(key, wav, "audio/wav")

  logDevelopmentEvent("tts.synthesised", {
    characters: trimmed.length,
    bytes: wav.length,
    durationMs: Date.now() - startedAt,
  })

  return key
}

/** A temporary URL the browser can play. */
export function playbackUrl(key: string): Promise<string> {
  return getFileUrl(key, URL_LIFETIME_SECONDS)
}
