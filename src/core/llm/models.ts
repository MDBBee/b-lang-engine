export const LLM_PROVIDERS = [
  { value: "openrouter", label: "OpenRouter (Cloud)" },
  {
    value: "ollama",
    label: "Ollama (Local)",
    disabledReason: "only available when b-lang runs on your device",
  },
  {
    value: "lmstudio",
    label: "LM Studio (Local)",
    disabledReason: "only available when b-lang runs on your device",
  },
] as const

export const LOCAL_LLM_PROVIDERS = ["ollama", "lmstudio"] as const

export type LocalLlmProvider = (typeof LOCAL_LLM_PROVIDERS)[number]

export function isLocalProvider(provider: string): provider is LocalLlmProvider {
  return (LOCAL_LLM_PROVIDERS as readonly string[]).includes(provider)
}

export const LOCAL_TTS_PROVIDER = "server"

export const TTS_PROVIDERS = [
  ...LLM_PROVIDERS,
  { value: LOCAL_TTS_PROVIDER, label: "Local (this server)" },
] as const

export const SERVER_TTS_MODEL = "piper"
export const SERVER_TTS_MODELS = [
  {
    value: SERVER_TTS_MODEL,
    label: "Piper (Finnish, offline)",
    provider: "Local",
    contextWindow: 0,
  },
] as const

export const DEVICE_STT_PROVIDER = "device"

export const LOCAL_STT_PROVIDER = "server"

export const STT_PROVIDERS = [
  { value: DEVICE_STT_PROVIDER, label: "Your browser (live text)" },
  { value: "openrouter", label: "OpenRouter (Cloud)" },
  { value: LOCAL_STT_PROVIDER, label: "Local (this server)" },
] as const

export const DEVICE_STT_MODEL = "browser"
export const DEVICE_STT_MODELS = [
  {
    value: DEVICE_STT_MODEL,
    label: "Your browser (live text)",
    provider: "This device",
    contextWindow: 0,
  },
] as const

export function isDeviceSttModel(model: string): boolean {
  return model === DEVICE_STT_MODEL
}

export const SERVER_STT_MODEL = "orukeet"
export const SERVER_STT_MODELS = [
  {
    value: SERVER_STT_MODEL,
    label: "Orukeet (Finnish, offline)",
    provider: "Local",
    contextWindow: 0,
  },
] as const

export function isServerSttModel(model: string): boolean {
  return model === SERVER_STT_MODEL
}

export function sttProviderForModel(model: string): string {
  if (isDeviceSttModel(model)) return DEVICE_STT_PROVIDER
  if (isServerSttModel(model)) return LOCAL_STT_PROVIDER
  return "openrouter"
}

export const LLM_TASKS = [
  "tutorial",
  "evaluation",
  "chatbot",
  "taxi-exam",
  "translation",
  "vision",
] as const
export const LLM_APPLICATIONS = ["text-vision", "audio-tts", "audio-stt"] as const
export type LlmApplication = (typeof LLM_APPLICATIONS)[number]
export type LlmTask = (typeof LLM_TASKS)[number]

export const API_KEY_ENV_PATTERN = /^[A-Z][A-Z0-9_]*_API_KEY$/

export function isRateLimitError(error: unknown): boolean {
  if (error && typeof error === "object") {
    const status = (error as { status?: number }).status
    const code = (error as { code?: string }).code
    if (status === 429 || code === "rate_limit_exceeded") return true
  }
  return false
}
