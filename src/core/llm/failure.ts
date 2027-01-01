import { DrizzleQueryError } from "drizzle-orm"
import { APIError } from "openai"
import { StorageError } from "../storage/s3.js"
import { LLMError } from "./client.js"
import { isQuotaError } from "./factory.js"
import { isRateLimitError } from "./models.js"

export const INTERNAL_MESSAGE = "Something went wrong on our side. Please try again."

const HIDDEN_CODES = new Set(["LLM_NOT_CONFIGURED"])

export function isModelFailure(error: unknown): boolean {
  return error instanceof APIError || isQuotaExhausted(error)
}

export function publicReason(error: unknown): string {
  const hidden =
    error instanceof DrizzleQueryError ||
    error instanceof StorageError ||
    (error instanceof LLMError && HIDDEN_CODES.has(error.code))
  if (hidden) {
    console.error("[failure] hidden from the user:", error)
    return INTERNAL_MESSAGE
  }
  return error instanceof Error ? error.message : String(error)
}

export function describeModelFailure(
  model: string,
  error: unknown,
): { code: string; message: string; status: number } {
  if (isQuotaExhausted(error)) {
    return {
      code: "MODEL_QUOTA_EXCEEDED",
      message: `${model} has used up its allowance for now. Choose another model in Settings.`,
      status: 429,
    }
  }
  if (isRateLimitError(error)) {
    return {
      code: "MODEL_RATE_LIMITED",
      message: `${model} is rate limited (429). Wait a moment, or choose another model in Settings.`,
      status: 429,
    }
  }
  return {
    code: "MODEL_FAILED",
    message: `${model} could not answer: ${publicReason(error)}`,
    status: 502,
  }
}

function isQuotaExhausted(error: unknown): boolean {
  return isQuotaError(error) || (error instanceof LLMError && error.code === "QUOTA_EXCEEDED")
}
