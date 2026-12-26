export type Voice =
  | { provider: "server" }
  | {
      provider: "openrouter"
      model: string
      label: string
      voices: string[]
      format: "mp3" | "pcm"
    }

const PIPER_VERSION = "fi-harri-medium-int8-r1.0"

export function voiceVersion(voice: Voice): string {
  return voice.provider === "server"
    ? PIPER_VERSION
    : `openrouter|${voice.model}|${voice.voices.join("+")}|${voice.format}|r1`
}

export function voiceFormat(voice: Voice): { extension: string; contentType: string } {
  if (voice.provider === "server" || voice.format === "pcm") {
    return { extension: "wav", contentType: "audio/wav" }
  }
  return { extension: "mp3", contentType: "audio/mpeg" }
}
