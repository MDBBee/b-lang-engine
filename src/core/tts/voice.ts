/**
 * Which voice a clip is spoken in, and what that means for storage.
 *
 * Recordings are content-addressed, so the voice has to be part of the address. Keying on
 * the text alone would hand a Piper recording back after an admin switched to a cloud
 * voice, and the switch would look like it had done nothing. The format differs too:
 * Piper is encoded here as WAV, while OpenRouter returns mp3.
 */

export type Voice =
  | { provider: "server" }
  | { provider: "openrouter"; model: string; label: string }

/**
 * Bumped when a voice or speaking rate changes, so recordings made by an older voice are
 * not served alongside new ones that sound different. The cloud version carries the model
 * id, because that *is* the voice.
 */
const PIPER_VERSION = "fi-harri-medium-int8-r1.0"

export function voiceVersion(voice: Voice): string {
  return voice.provider === "server" ? PIPER_VERSION : `openrouter|${voice.model}|r1`
}

/** How the bytes are stored and served. S3 needs both, and they must agree. */
export function voiceFormat(voice: Voice): { extension: string; contentType: string } {
  return voice.provider === "server"
    ? { extension: "wav", contentType: "audio/wav" }
    : { extension: "mp3", contentType: "audio/mpeg" }
}

/** What to call this voice in a message to the person who has to act on it. */
export function voiceLabel(voice: Voice): string {
  return voice.provider === "server" ? "Piper (local)" : voice.label
}
