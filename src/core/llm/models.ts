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
    disabledReason: "Ollama is only available in local development (HTTP)",
  },
] as const

export type LLMProvider = (typeof LLM_PROVIDERS)[number]["value"]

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
  { value: SERVER_TTS_MODEL, label: "Piper (Finnish, offline)", provider: "Local", contextWindow: 0 },
] as const

/** Where a catalogue model can be used. Eligibility per task lives in catalogue.ts. */
export const LLM_TASKS = ["tutorial", "evaluation", "chatbot", "taxi-exam", "vision"] as const
export const LLM_APPLICATIONS = ["text-vision", "audio-tts"] as const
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
