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

/** Where a catalogue model can be used. Eligibility per task lives in catalogue.ts. */
export const LLM_TASKS = ["tutorial", "evaluation", "chatbot", "taxi-exam", "vision"] as const
export type LlmTask = (typeof LLM_TASKS)[number]

/**
 * Env var names a model may read its key from. The suffix rule stops an admin
 * pointing a model at an unrelated secret such as DATABASE_URL, which would then be
 * sent to a model provider as a bearer token.
 */
export const API_KEY_ENV_PATTERN = /^[A-Z][A-Z0-9_]*_API_KEY$/

/**
 * Fallback when a user's chosen model is not enabled for taxi-exam generation.
 *
 * A plain constant, not a query: `generateBankQuestionsSchema` uses it as a zod
 * default and must stay synchronous. It is also the seeded catalogue's only model
 * with `taxiExamBaseline: "passed"`.
 */
export const DEFAULT_TAXI_EXAM_MODEL = "openai/gpt-4o-mini"

export function isRateLimitError(error: unknown): boolean {
  if (error && typeof error === "object") {
    const status = (error as { status?: number }).status
    const code = (error as { code?: string }).code
    if (status === 429 || code === "rate_limit_exceeded") return true
  }
  return false
}
