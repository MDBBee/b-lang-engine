/**
 * Provider constants and error predicates. **This file must not import the database.**
 *
 * `modules/taxi-exam/validators` imports from here, and the MCP server imports those
 * validators while running with no DATABASE_URL. A `db` import would make
 * `core/config.ts` throw at import time and the MCP server would not start.
 *
 * The model catalogue itself now lives in the `llm_models` table; read it through
 * `core/llm/catalogue.ts`. The hardcoded LLM_MODELS array and the four task lists
 * (TUTORIAL_MODELS, EVALUATION_MODELS, CHATBOT_MODELS, TAXI_EXAM_MODEL_OPTIONS) were
 * replaced by rows whose capabilities decide where each model may be used.
 */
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

/**
 * The providers that run on the visitor's own machine, not behind an API key.
 *
 * Both are reached from the **browser**, never from this engine: they listen on
 * loopback, so a deployed engine cannot see them. Nothing here holds a model list for
 * them either — the device is asked what it has installed, so these never appear in
 * `llm_models`. That is why every eligibility check short-circuits on them: there is no
 * catalogue row to check against.
 *
 * Use this predicate rather than comparing against `"ollama"`. Most of those comparisons
 * meant "runs in the browser" rather than "is Ollama", and each one left behind is a
 * place the second local provider is silently treated as a cloud model.
 */
export const LOCAL_LLM_PROVIDERS = ["ollama", "lmstudio"] as const

export type LocalLlmProvider = (typeof LOCAL_LLM_PROVIDERS)[number]

export function isLocalProvider(provider: string): provider is LocalLlmProvider {
  return (LOCAL_LLM_PROVIDERS as readonly string[]).includes(provider)
}

/**
 * Speech has its own provider list: "server" is this engine's bundled Piper voice, which
 * no chat or generation call can use. Keeping it out of LLM_PROVIDERS keeps it out of the
 * chat and generate pickers, which read that list.
 */
/** The provider value meaning "synthesise here, with the bundled voice". */
export const LOCAL_TTS_PROVIDER = "server"

export const TTS_PROVIDERS = [
  ...LLM_PROVIDERS,
  { value: LOCAL_TTS_PROVIDER, label: "Local (this server)" },
] as const

/**
 * The local provider, and the one voice it offers.
 *
 * The stored value stays `server` so the rows already written keep resolving; only the
 * label says "Local", which is what it is to the person choosing it.
 */
export const SERVER_TTS_MODEL = "piper"
export const SERVER_TTS_MODELS = [
  {
    value: SERVER_TTS_MODEL,
    label: "Piper (Finnish, offline)",
    provider: "Local",
    contextWindow: 0,
  },
] as const

/**
 * The provider value meaning "the browser recognises the speech itself".
 *
 * No model and no key: the Web Speech API runs on the visitor's device, free and with
 * live text. Kept out of `LLM_PROVIDERS` for the reason `server` is — no chat or
 * generation call can use it.
 */
export const DEVICE_STT_PROVIDER = "device"

/**
 * The provider value meaning "transcribe here, with the bundled Orukeet model".
 *
 * Named `server` to match `LOCAL_TTS_PROVIDER`, and kept distinct from it because the two
 * are independent choices: an engine may speak with Piper and still transcribe in the
 * cloud, or the reverse.
 */
export const LOCAL_STT_PROVIDER = "server"

/**
 * How speech becomes text. Device first, because it is free and shows words as they are
 * spoken; the cloud is what the browsers Apple will not let transcribe have to use.
 *
 * **Three, and the third is expensive.** `server` transcribes here with a bundled model.
 * A Whisper small held this place until 2026-12-23 and was removed for costing ~1.3 GB of
 * RSS while reading a 30-second window at most, with nothing in the app able to split a
 * longer recording. Orukeet took its place on 2026-12-25: it reads a full 60 seconds,
 * which is all `MAX_MS` allows, and costs the same ~1.4 GB. That budget is the whole of
 * the decision, so nothing selects it by default and the weights load lazily.
 */
export const STT_PROVIDERS = [
  { value: DEVICE_STT_PROVIDER, label: "Your browser (live text)" },
  { value: "openrouter", label: "OpenRouter (Cloud)" },
  { value: LOCAL_STT_PROVIDER, label: "Local (this server)" },
] as const

/**
 * The model id meaning "the browser recognises the speech itself".
 *
 * The browser is not a model and needs no row, but it is **a choice in the same list** as
 * the models — that is how both surfaces offer one flat question, "what converts speech",
 * rather than a provider and a model that must agree. See `sttProviderForModel`.
 */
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

/**
 * The model id the local recognizer answers to.
 *
 * **This value is what routes a transcription**, not the provider — see
 * `modules/transcribe/service.ts`. The gear's "Your browser" row keeps whichever model is
 * saved, so a browser that cannot recognise speech falls back to that model; branching on
 * the provider instead would send a `device` + `orukeet` pair to the cloud.
 */
export const SERVER_STT_MODEL = "orukeet"
export const SERVER_STT_MODELS = [
  {
    value: SERVER_STT_MODEL,
    label: "Orukeet (Finnish, offline)",
    provider: "Local",
    contextWindow: 0,
  },
] as const

/** Whether a transcription model is the bundled one rather than a catalogue row. */
export function isServerSttModel(model: string): boolean {
  return model === SERVER_STT_MODEL
}

/**
 * The provider a transcription model belongs to.
 *
 * The pair is derived rather than chosen twice: a saved provider and model that disagree
 * would be two answers to one question, and every reader would have to decide which wins.
 */
export function sttProviderForModel(model: string): string {
  if (isDeviceSttModel(model)) return DEVICE_STT_PROVIDER
  if (isServerSttModel(model)) return LOCAL_STT_PROVIDER
  return "openrouter"
}

/** Where a catalogue model can be used. Eligibility per task lives in catalogue.ts. */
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

/**
 * Env var names a model may read its key from. The suffix rule stops an admin
 * pointing a model at an unrelated secret such as DATABASE_URL, which would then be
 * sent to a model provider as a bearer token.
 */
export const API_KEY_ENV_PATTERN = /^[A-Z][A-Z0-9_]*_API_KEY$/

/**
 * There are deliberately no default-model constants here.
 *
 * A hardcoded default outlives the catalogue row it names: delete that model as an
 * admin and the constant still points at it, so every user without an explicit choice
 * gets a model the app cannot call. Defaults are resolved from the `llm_models` table
 * instead — see `modules/settings/service.ts`. The table is the only source of truth.
 */

export function isRateLimitError(error: unknown): boolean {
  if (error && typeof error === "object") {
    const status = (error as { status?: number }).status
    const code = (error as { code?: string }).code
    if (status === 429 || code === "rate_limit_exceeded") return true
  }
  return false
}
