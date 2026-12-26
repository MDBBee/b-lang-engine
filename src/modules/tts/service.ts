import { storeFinnishAudio, playbackUrl } from "../../core/tts/cache.js"
import { ttsVoiceFor } from "../settings/service.js"

export async function speakFinnishText(text: string, userId: string): Promise<{ url: string }> {
  const key = await storeFinnishAudio(text, await ttsVoiceFor(userId))
  return { url: await playbackUrl(key) }
}
