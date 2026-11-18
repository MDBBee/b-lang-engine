// `structuredOutputs` records whether OpenRouter lists structured_outputs in
// the model's supported_parameters. Only that counts: taxi-exam generation sends
// a json_schema response_format with provider.require_parameters, so a model
// listing plain response_format alone matches zero providers and returns
// "404 No endpoints found that can handle the requested parameters".
// Verified against https://openrouter.ai/api/v1/models on 2026-11-17.
//
// `taxiExamBaseline` is what scripts/taxi-baseline.ts measured on 2026-11-17.
// "passed" means it produced evidenced questions reliably; "failed" means it did
// not, and such a model is kept out of taxi-exam generation however capable its
// parameter list looks.
export const LLM_MODELS = [
  { value: "openai/gpt-4o-mini", label: "GPT-4o Mini", provider: "OpenAI", contextWindow: 128_000, structuredOutputs: true , taxiExamBaseline: "passed" as const },
  { value: "qwen/qwen3.7-flash", label: "Qwen 3.7 Flash", provider: "Qwen", contextWindow: 1_000_000, structuredOutputs: false , taxiExamBaseline: "unmeasured" as const },
  { value: "nvidia/nemotron-3.5-super-vl:free", label: "Nemotron 3.5 Super VL", provider: "NVIDIA", contextWindow: 1_000_000, structuredOutputs: true , taxiExamBaseline: "unmeasured" as const },
  { value: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free", label: "Nemotron 3 Nano 30b", provider: "NVIDIA", contextWindow: 256_000, structuredOutputs: false , taxiExamBaseline: "unmeasured" as const },
  { value: "google/gemma-4-26b-a4b-it:free", label: "Google Gemma 4 26b", provider: "GOOGLE", contextWindow: 256_000, structuredOutputs: false , taxiExamBaseline: "unmeasured" as const },
  { value: "cohere/north-mini-code:free", label: "Cohere Mini Code", provider: "COHERE", contextWindow: 256_000, structuredOutputs: false , taxiExamBaseline: "unmeasured" as const },
  { value: "openrouter/free", label: "Openrouter Free", provider: "OPENROUTER", contextWindow: 128_000, structuredOutputs: true , taxiExamBaseline: "failed" as const },
] as const

export const LLM_PROVIDERS = [
  { value: "openrouter", label: "OpenRouter (Cloud)" },
  {
    value: "ollama",
    label: "Ollama (Local)",
    disabledReason: "Ollama is only available in local development (HTTP)",
  },
] as const

export type AllowedModel = (typeof LLM_MODELS)[number]["value"]
export type LLMProvider = (typeof LLM_PROVIDERS)[number]["value"]

export const ALLOWED_MODELS: AllowedModel[] = LLM_MODELS.map((model) => model.value)

export const FREE_MODELS: AllowedModel[] = ALLOWED_MODELS.filter(
  (model) => model.includes(":free") || model === "openrouter/free",
)

export const PAID_MODELS: AllowedModel[] = ALLOWED_MODELS.filter(
  (model) => !FREE_MODELS.includes(model),
)

export const TUTORIAL_MODELS: AllowedModel[] = [...FREE_MODELS, ...PAID_MODELS]
export const EVALUATION_MODELS: AllowedModel[] = [...FREE_MODELS, ...PAID_MODELS]
export const CHATBOT_MODELS = ALLOWED_MODELS
/**
 * Models offered for taxi-exam generation: they must be able to return the
 * structured payload, and must not have failed the baseline.
 *
 * `openrouter/free` is excluded on both counts in practice. It routes to a
 * random free model, and the 2026-11-17 baseline scored 2/10: reasoning models
 * spent the whole output budget before emitting content, and the rest timed out.
 */
export const TAXI_EXAM_MODEL_OPTIONS = LLM_MODELS.filter(
  (model) => model.structuredOutputs && model.taxiExamBaseline !== "failed",
)

export const TAXI_EXAM_MODELS: AllowedModel[] = TAXI_EXAM_MODEL_OPTIONS.map((model) => model.value)

/** Reliable default: it passed the baseline and supports structured outputs. */
export const DEFAULT_TAXI_EXAM_MODEL: AllowedModel = "openai/gpt-4o-mini"

export function isTaxiExamModel(model: string): model is AllowedModel {
  return (TAXI_EXAM_MODELS as string[]).includes(model)
}

/** Why a model cannot be used for taxi-exam generation, or null if it can. */
export function taxiExamModelRejection(model: string): string | null {
  if (isTaxiExamModel(model)) return null
  const known = LLM_MODELS.find((candidate) => candidate.value === model)
  if (known?.taxiExamBaseline === "failed") {
    return `${known.label} failed the taxi-exam generation baseline and is not offered. Pick one of: ${TAXI_EXAM_MODELS.join(", ")}.`
  }
  if (known) {
    return `${known.label} cannot return structured output, which taxi-exam generation requires. Pick one of: ${TAXI_EXAM_MODELS.join(", ")}.`
  }
  return `"${model}" is not an allowed taxi-exam model. Pick one of: ${TAXI_EXAM_MODELS.join(", ")}.`
}

export function isRateLimitError(error: unknown): boolean {
  if (error && typeof error === "object") {
    const status = (error as { status?: number }).status
    const code = (error as { code?: string }).code
    if (status === 429 || code === "rate_limit_exceeded") return true
  }
  return false
}

export function getModelList(task: "tutorial" | "evaluation" | "chatbot" = "tutorial"): AllowedModel[] {
  switch (task) {
    case "tutorial":
      return TUTORIAL_MODELS
    case "evaluation":
      return EVALUATION_MODELS
    case "chatbot":
      return CHATBOT_MODELS
    default:
      return TUTORIAL_MODELS
  }
}
