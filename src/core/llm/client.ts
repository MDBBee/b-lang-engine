import OpenAI from "openai"
import { env } from "../config.js"

export class LLMError extends Error {
  constructor(
    message: string,
    public code: string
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

export function createLLMClient(): OpenAI {
  if (!env.OPENROUTER_API_KEY) {
    throw new LLMError("OPENROUTER_API_KEY not configured", "LLM_NOT_CONFIGURED")
  }

  return new OpenAI({
    apiKey: env.OPENROUTER_API_KEY,
    baseURL: "https://openrouter.ai/api/v1",
  })
}
