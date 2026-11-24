import OpenAI from "openai";
import { randomUUID } from "node:crypto";
import { logDevelopmentEvent } from "../logging.js";
import { LLMError } from "./client.js";

export class LLMClientFactory {
  private static instance: LLMClientFactory;
  private clients: Map<string, OpenAI> = new Map();
  private readonly maxRetries = 3;
  private readonly baseDelay = 1000; // 1 second
  private readonly rateLimitBaseDelay = 8000; // 8 seconds for 429 responses

  private constructor() {}

  static getInstance(): LLMClientFactory {
    if (!LLMClientFactory.instance) {
      LLMClientFactory.instance = new LLMClientFactory();
    }
    return LLMClientFactory.instance;
  }

  /**
   * Get or create a cached client for one API key (from `catalogue.apiKeyFor`).
   * Cached by key, not model: a client is model-agnostic, and keying by model would
   * keep using an old key after an admin changes the model's `apiKeyEnv`.
   */
  getClient(apiKey: string): OpenAI {
    if (!this.clients.has(apiKey)) {
      this.clients.set(apiKey, this.createClient(apiKey));
    }
    return this.clients.get(apiKey)!;
  }

  /**
   * Execute an LLM call with exponential backoff retry logic
   */
  async executeWithRetry<T>(
    operation: () => Promise<T>,
    context: { model: string; operation: string },
  ): Promise<T> {
    let lastError: Error | null = null;
    const requestId = randomUUID();

    for (let attempt = 1; attempt <= this.maxRetries; attempt++) {
      try {
        const result = await operation();
        
        if (attempt > 1) {
          logDevelopmentEvent("llm.retry_success", {
            ...context,
            attempt,
          });
        }
        
        return result;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        
        const isRateLimit = this.isRateLimitError(error);
        const isServerError = this.isServerError(error);
        const details = providerErrorDetails(error);
        
        // A spent daily quota will not clear by waiting, so it fails fast with an
        // actionable message instead of burning the remaining attempts.
        if (isQuotaError(error)) {
          logDevelopmentEvent("llm.quota_exceeded", {
            ...context,
            requestId,
            ...details,
          });
          throw new LLMError(
            "The model provider's free quota for today is used up. Add credits or pick another model, then generate again.",
            "QUOTA_EXCEEDED",
          );
        }
        
        // Don't retry on client errors (4xx except 429)
        if (!isRateLimit && !isServerError && attempt < this.maxRetries) {
          logDevelopmentEvent("llm.request_failed", {
            ...context,
            requestId,
            attempt,
            retryable: false,
            ...details,
          });
          throw lastError;
        }
        
        logDevelopmentEvent("llm.retry_attempt", {
          ...context,
          requestId,
          attempt,
          maxRetries: this.maxRetries,
          isRateLimit,
          isServerError,
          ...details,
        });
        
        if (attempt < this.maxRetries) {
          const delay = this.retryDelayMs(error, attempt, isRateLimit);
          logDevelopmentEvent("llm.retry_waiting", {
            ...context,
            attempt,
            delayMs: delay,
          });
          await this.sleep(delay);
        }
      }
    }

    logDevelopmentEvent("llm.retry_exhausted", {
      ...context,
      requestId,
      attempts: this.maxRetries,
      ...providerErrorDetails(lastError),
    });

    throw lastError ?? new LLMError("All retry attempts failed", "RETRY_EXHAUSTED");
  }

  /**
   * Log request details before making LLM call
   */
  logRequest(context: {
    model: string;
    operation: string;
    messages?: Array<{ role: string; content: string }>;
    temperature?: number;
    maxTokens?: number;
    toolCount?: number;
  }) {
    logDevelopmentEvent("llm.request", {
      model: context.model,
      operation: context.operation,
      messageCount: context.messages?.length ?? 0,
      temperature: context.temperature,
      maxTokens: context.maxTokens,
      toolCount: context.toolCount,
    });
  }

  /**
   * Log response details after LLM call
   */
  logResponse(context: {
    model: string;
    operation: string;
    success: boolean;
    duration?: number;
    tokensUsed?: number;
    responseId?: string;
    finishReason?: string | null;
    toolCallCount?: number;
    error?: string;
  }) {
    logDevelopmentEvent("llm.response", {
      model: context.model,
      operation: context.operation,
      success: context.success,
      duration: context.duration,
      tokensUsed: context.tokensUsed,
      responseId: context.responseId,
      finishReason: context.finishReason,
      toolCallCount: context.toolCallCount,
      error: context.error,
    });
  }

  private createClient(apiKey: string): OpenAI {
    if (!apiKey) {
      throw new LLMError("OPENROUTER_API_KEY not configured", "LLM_NOT_CONFIGURED");
    }

    return new OpenAI({
      apiKey,
      baseURL: "https://openrouter.ai/api/v1",
    });
  }

  private calculateBackoff(attempt: number, baseDelay = this.baseDelay): number {
    // Exponential backoff: 1s, 2s, 4s
    const exponentialDelay = baseDelay * Math.pow(2, attempt - 1);
    // Add jitter: ±25% random variation
    const jitter = exponentialDelay * 0.25 * (Math.random() * 2 - 1);
    return Math.round(exponentialDelay + jitter);
  }

  /** Honours the provider's Retry-After header, and waits longer for rate limits. */
  private retryDelayMs(error: unknown, attempt: number, isRateLimit: boolean): number {
    const retryAfter = retryAfterMs(error);
    if (retryAfter !== null) return retryAfter;
    return this.calculateBackoff(attempt, isRateLimit ? this.rateLimitBaseDelay : this.baseDelay);
  }

  private isRateLimitError(error: unknown): boolean {
    if (error && typeof error === "object") {
      const status = (error as { status?: number }).status;
      const code = (error as { code?: string }).code;
      return status === 429 || code === "rate_limit_exceeded";
    }
    return false;
  }

  private isServerError(error: unknown): boolean {
    if (error && typeof error === "object") {
      const status = (error as { status?: number }).status;
      return status !== undefined && status >= 500 && status < 600;
    }
    return false;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}

/** True when the provider reports an exhausted allowance rather than a short pause. */
export function isQuotaError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  if (!/429|rate limit/i.test(message)) return false;
  return /per[- ]?day|daily|quota|credits|insufficient/i.test(message);
}

/** Milliseconds to wait, based on the provider's Retry-After header when present. */
function retryAfterMs(error: unknown): number | null {
  if (!error || typeof error !== "object") return null;
  const headers = (error as { headers?: { get?: (name: string) => string | null } }).headers;
  const value = headers?.get?.("retry-after");
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isNaN(date) ? null : Math.max(0, date - Date.now());
}

function providerErrorDetails(error: unknown) {  if (!error || typeof error !== "object") {
    return { errorMessage: String(error) };
  }
  const value = error as {
    message?: unknown;
    status?: unknown;
    type?: unknown;
    param?: unknown;
    request_id?: unknown;
    requestID?: unknown;
  };
  return {
    errorName: error instanceof Error ? error.name : undefined,
    errorMessage: typeof value.message === "string" ? value.message : String(error),
    providerStatus: typeof value.status === "number" ? value.status : undefined,
    providerType: typeof value.type === "string" ? value.type : undefined,
    providerParam: typeof value.param === "string" ? value.param : undefined,
    providerRequestId: typeof value.request_id === "string"
      ? value.request_id
      : typeof value.requestID === "string" ? value.requestID : undefined,
  };
}
