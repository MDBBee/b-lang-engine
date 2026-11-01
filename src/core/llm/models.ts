export const ALLOWED_MODELS = [
  "openai/gpt-4o-mini",
  "qwen/qwen3.7-flash",
  "nvidia/nemotron-3.5-super-vl:free",
  "cohere/north-mini-code:free",
  "google/gemma-4-26b-a4b-it:free",
  "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
  "openrouter/free",
] as const

export type AllowedModel = (typeof ALLOWED_MODELS)[number]

export const FREE_MODELS: AllowedModel[] = ALLOWED_MODELS.filter(
  (m) => m.includes(":free") || m === "openrouter/free"
)

export const PAID_MODELS: AllowedModel[] = ALLOWED_MODELS.filter(
  (m) => !FREE_MODELS.includes(m as AllowedModel)
)

export const TUTORIAL_MODELS: AllowedModel[] = [
  ...FREE_MODELS,
  ...PAID_MODELS,
]

export const EVALUATION_MODELS: AllowedModel[] = [
  ...FREE_MODELS,
  ...PAID_MODELS,
]

export const CHATBOT_MODELS: AllowedModel[] = [
  "openrouter/free",
  "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
  "google/gemma-4-26b-a4b-it:free",
  "cohere/north-mini-code:free",
  "openai/gpt-4o-mini",
  "qwen/qwen3.7-flash",
]

export const TAXI_EXAM_MODELS = [
  "openai/gpt-4o-mini",
  "qwen/qwen3.7-flash",
  "google/gemma-4-26b-a4b-it:free",
] as const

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
