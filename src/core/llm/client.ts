import OpenAI from "openai"
import { env } from "../config.js"

export class LLMError extends Error {
  constructor(
    message: string,
    public code: string,
  ) {
    super(message)
    this.name = "LLMError"
  }
}

export class VisionError extends LLMError {
  constructor(message: string, code: string) {
    super(message, code)
    this.name = "VisionError"
  }
}

/**
 * An OpenRouter client. Pass the model's own key from `catalogue.apiKeyFor(model)`;
 * without one it falls back to OPENROUTER_API_KEY.
 */
export function createLLMClient(apiKey: string | undefined = env.OPENROUTER_API_KEY): OpenAI {
  if (!apiKey) {
    throw new LLMError("OPENROUTER_API_KEY not configured", "LLM_NOT_CONFIGURED")
  }

  return new OpenAI({
    apiKey,
    baseURL: "https://openrouter.ai/api/v1",
  })
}
