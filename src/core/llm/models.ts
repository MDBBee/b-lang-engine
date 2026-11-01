export const LLM_MODELS = [
  { value: "openai/gpt-4o-mini", label: "GPT-4o Mini", provider: "OpenAI", contextWindow: 128_000 },
  { value: "qwen/qwen3.7-flash", label: "Qwen 3.7 Flash", provider: "Qwen", contextWindow: 1_000_000 },
  { value: "nvidia/nemotron-3.5-super-vl:free", label: "Nemotron 3.5 Super VL", provider: "NVIDIA", contextWindow: 1_000_000 },
  { value: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free", label: "Nemotron 3 Nano 30b", provider: "NVIDIA", contextWindow: 256_000 },
  { value: "google/gemma-4-26b-a4b-it:free", label: "Google Gemma 4 26b", provider: "GOOGLE", contextWindow: 256_000 },
  { value: "cohere/north-mini-code:free", label: "Cohere Mini Code", provider: "COHERE", contextWindow: 256_000 },
  { value: "openrouter/free", label: "Openrouter Free", provider: "OPENROUTER", contextWindow: 128_000 },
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
export const TAXI_EXAM_MODELS = ALLOWED_MODELS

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
