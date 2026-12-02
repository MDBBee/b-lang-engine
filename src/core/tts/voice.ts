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
  | {
      provider: "openrouter"
      model: string
      label: string
      /**
       * Voice ids in speaker order: the first reads an announcement or the first
       * speaker, the second answers. Empty means the provider picks, which is what made
       * Fish read Finnish in a non-Finnish voice.
       */
      voices: string[]
      /**
       * The wire format requested, from the model's declared `response_format` values.
       * Decided when the voice is resolved rather than from the response, because the
       * cache key — and so the stored object's extension — has to be known before the
       * call. `pcm` is wrapped as WAV, so it is stored and served as WAV.
       */
      format: "mp3" | "pcm"
    }

/**
 * Bumped when a voice or speaking rate changes, so recordings made by an older voice are
 * not served alongside new ones that sound different. The cloud version carries the model
 * id, because that *is* the voice.
 */
const PIPER_VERSION = "fi-harri-medium-int8-r1.0"

/**
 * The voice ids are part of the version, not just the model: changing which Finnish
 * speaker reads a passage has to produce a new recording, or the old one would be served
 * and the change would look as though it had not applied.
 */
export function voiceVersion(voice: Voice): string {
  return voice.provider === "server"
    ? PIPER_VERSION
    : `openrouter|${voice.model}|${voice.voices.join("+")}|${voice.format}|r1`
}

/**
 * How the bytes are stored and served. S3 needs both, and they must agree.
 *
 * A `pcm` model is stored as WAV, because the PCM is given a WAV header on the way in —
 * nothing downstream should know the difference.
 */
export function voiceFormat(voice: Voice): { extension: string; contentType: string } {
  if (voice.provider === "server" || voice.format === "pcm") {
    return { extension: "wav", contentType: "audio/wav" }
  }
  return { extension: "mp3", contentType: "audio/mpeg" }
}

/** What to call this voice in a message to the person who has to act on it. */
export function voiceLabel(voice: Voice): string {
  return voice.provider === "server" ? "Piper (local)" : voice.label
}
