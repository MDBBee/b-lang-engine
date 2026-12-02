import { storeFinnishAudio, playbackUrl } from "../../core/tts/cache.js"
import { ttsVoiceFor } from "../settings/service.js"

/**
 * A playable URL for a short piece of Finnish, synthesising it once and reusing the
 * recording on every later request.
 *
 * The same content-addressed cache the listening questions use: identical text in the
 * same voice lands on the same S3 object, so a word a learner replays never costs a
 * second synthesis. The voice comes from the TTS setting, so switching model in Settings
 * changes what this speaks; `storeFinnishAudio` raises a message naming the model when
 * the chosen one cannot speak, rather than falling back to a different voice.
 */
export async function speakFinnishText(text: string, userId: string): Promise<{ url: string }> {
  const key = await storeFinnishAudio(text, await ttsVoiceFor(userId))
  return { url: await playbackUrl(key) }
}
