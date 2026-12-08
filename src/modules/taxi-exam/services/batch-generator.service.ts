import OpenAI from "openai"
import { z } from "zod"
import { zodResponseFormat } from "openai/helpers/zod"
import { LLMClientFactory } from "../../../core/llm/factory.js"
import { apiKeyFor } from "../../../core/llm/catalogue.js"
import { logDevelopmentEvent } from "../../../core/logging.js"
import { TaxiExamSourceEvidenceError } from "../errors.js"
import type { TaxiExamQuestion, TaxiExamSectionId } from "../questions.js"
import { TAXI_EXAM_SECTIONS } from "../questions.js"
import {
  generatedTaxiExamQuestionSchema,
  type GenerateTaxiExamInput,
  taxiExamGeneratedResponseSchema,
} from "../validators/index.js"
import { buildQuestionPrompt, buildSystemPrompt } from "./prompt-builder.service.js"
import {
  TaxiExamKnowledgeBaseService,
  sectionSearchTerms,
  type TaxiExamCorpusSource,
  type TaxiExamEvidencePassage,
} from "./knowledge-base.service.js"
import { shapeQuestion } from "./question-shaper.service.js"

/** Passages handed to the model as evidence for one question. */
const passageLimit = 8
/** One repair attempt after a schema or evidence failure, then give up. */
const maxGenerationAttempts = 2
/**
 * The structured answer itself is ~700 tokens. The headroom is for models that
 * emit reasoning tokens first: those count against max_tokens, and a tight cap
 * made them return finish_reason "length" with no content at all.
 */
const maxOutputTokens = 6000

/** Loose shape used to salvage a valid question from a flaky model response. */
const looseResponseSchema = z.object({
  questions: z.array(z.unknown()),
  sourceGap: z
    .object({
      topic: z.string(),
      missing: z.string(),
    })
    .nullable()
    .optional(),
})

export class BatchGeneratorService {
  private factory = LLMClientFactory.getInstance()
  private knowledgeBase = new TaxiExamKnowledgeBaseService()

  /** Generate one validated, grounded question for a section. */
  async generateQuestion(
    input: GenerateTaxiExamInput,
    sectionId: TaxiExamSectionId,
    avoid: string[],
    objectives: string[],
    instructions?: string,
    signal?: AbortSignal,
  ): Promise<TaxiExamQuestion> {
    const section = TAXI_EXAM_SECTIONS.find((item) => item.id === sectionId)!
    const sources = await this.knowledgeBase.getSources(sectionId, input.customPrompt, 1000)
    const client = this.factory.getClient(await apiKeyFor(input.model))
    return this.generateOne(
      client,
      input,
      sectionId,
      section.title,
      avoid,
      objectives,
      sources,
      instructions,
      signal,
    )
  }

  /**
   * One question, one LLM call. The engine retrieves the evidence first, so the
   * model no longer spends a round-trip choosing a search query it cannot
   * influence anyway. A schema or evidence failure gets one targeted repair.
   */
  private async generateOne(
    client: OpenAI,
    input: GenerateTaxiExamInput,
    sectionId: TaxiExamSectionId,
    sectionTitle: string,
    avoid: string[],
    objectives: string[],
    sources: TaxiExamCorpusSource[],
    instructions?: string,
    signal?: AbortSignal,
  ): Promise<TaxiExamQuestion> {
    const terms = sectionSearchTerms(sectionId, input.customPrompt)
    const passages = this.knowledgeBase.searchPassages(sources, terms, { limit: passageLimit })
    if (!passages.length) {
      throw new Error(
        `Source gap: ${sectionTitle}. The corpus has no passage matching this section's search terms, so no evidenced question can be written.`,
      )
    }

    let correction = instructions
    let lastError: unknown = null

    for (let attempt = 1; attempt <= maxGenerationAttempts; attempt += 1) {
      const startedAt = Date.now()
      try {
        const response = await this.requestQuestion(
          client,
          input,
          sectionId,
          sectionTitle,
          passages,
          avoid,
          objectives,
          correction,
          signal,
        )
        const selected = this.parseQuestion(response, sectionId)
        const question = await shapeQuestion({
          sectionId,
          question: selected,
          sources,
          knowledgeBase: this.knowledgeBase,
        })
        logDevelopmentEvent("taxi_exam.question_generated", {
          model: input.model,
          sectionId,
          attempt,
          responseId: response.id,
          questionId: question.id,
          questionLength: question.finnish.length,
          sourceCount: question.sources?.length ?? 0,
          passageCount: passages.length,
        })
        return question
      } catch (error) {
        lastError = error
        const message = error instanceof Error ? error.message : String(error)
        this.factory.logResponse({
          model: input.model,
          operation: "taxi_exam.generate_batch",
          success: false,
          duration: Date.now() - startedAt,
          error: message,
        })
        logDevelopmentEvent("taxi_exam.llm_request_failed", {
          model: input.model,
          sectionId,
          attempt,
          error: message,
        })

        if (signal?.aborted) throw error
        correction = correctionForGenerationError(error)
        // Only a correctable failure is worth another call.
        if (!correction || attempt === maxGenerationAttempts) break
        logDevelopmentEvent("taxi_exam.generation_repair", {
          model: input.model,
          sectionId,
          attempt,
          correction,
        })
      }
    }

    throw lastError instanceof Error ? lastError : new Error(String(lastError))
  }

  private async requestQuestion(
    client: OpenAI,
    input: GenerateTaxiExamInput,
    sectionId: TaxiExamSectionId,
    sectionTitle: string,
    passages: TaxiExamEvidencePassage[],
    avoid: string[],
    objectives: string[],
    instructions?: string,
    signal?: AbortSignal,
  ) {
    const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
      { role: "system", content: buildSystemPrompt(input.difficulty) },
      {
        role: "user",
        content: buildQuestionPrompt({
          input,
          sectionId,
          sectionTitle,
          passages,
          avoid,
          objectives,
          instructions,
        }),
      },
    ]
    const temperature = input.difficulty === "hard" ? 0.5 : 0.3

    this.factory.logRequest({
      model: input.model,
      operation: "taxi_exam.generate_batch",
      messages: messages.map((message) => ({
        role: message.role,
        content: typeof message.content === "string" ? message.content : "",
      })),
      temperature,
      maxTokens: maxOutputTokens,
      toolCount: 0,
    })

    // `provider` is an OpenRouter extension the OpenAI SDK does not type. Without
    // require_parameters a provider may silently drop response_format, which is
    // what produced the invalid-JSON failures. Casting keeps the non-streaming
    // return type that a bare @ts-expect-error would widen to a union.
    const body = {
      model: input.model,
      messages,
      response_format: zodResponseFormat(taxiExamGeneratedResponseSchema, "taxi_exam_question"),
      temperature,
      max_tokens: maxOutputTokens,
      provider: { require_parameters: true },
    } as unknown as OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming

    const response = await this.factory.executeWithRetry(
      () => client.chat.completions.create(body, { signal }),
      { model: input.model, operation: "taxi_exam.generate_batch" },
    )

    const choice = response.choices[0]
    this.factory.logResponse({
      model: input.model,
      operation: "taxi_exam.generate_batch",
      success: true,
      duration: 0,
      tokensUsed: response.usage?.total_tokens,
      responseId: response.id,
      finishReason: choice?.finish_reason,
      toolCallCount: 0,
    })
    logDevelopmentEvent("taxi_exam.model_response", {
      model: input.model,
      responseId: response.id,
      finishReason: choice?.finish_reason,
      contentLength: choice?.message.content?.length ?? 0,
      totalTokens: response.usage?.total_tokens,
    })
    return response
  }

  private parseQuestion(
    response: OpenAI.Chat.Completions.ChatCompletion,
    sectionId: TaxiExamSectionId,
  ) {
    const choice = response.choices[0]
    if (choice?.finish_reason === "length")
      throw new Error(
        `Question response was truncated at the output limit (response ${response.id}).`,
      )
    const content = typeof choice?.message.content === "string" ? choice.message.content : ""
    if (!content)
      throw new Error(
        `The model returned no structured question (finish reason ${choice?.finish_reason ?? "unknown"}).`,
      )

    let rawResponse: unknown
    try {
      rawResponse = JSON.parse(content)
    } catch {
      throw new Error(
        `The model returned invalid question JSON (${content.length} characters, response ${response.id}).`,
      )
    }

    const parsed = looseResponseSchema.safeParse(rawResponse)
    if (!parsed.success) {
      throw new Error(
        `The model returned an unexpected response shape: ${parsed.error.issues
          .slice(0, 3)
          .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
          .join("; ")}`,
      )
    }
    if (parsed.data.sourceGap) {
      throw new Error(
        `Source gap: ${parsed.data.sourceGap.topic}. ${parsed.data.sourceGap.missing}`,
      )
    }

    for (const [index, candidate] of parsed.data.questions.entries()) {
      const question = generatedTaxiExamQuestionSchema.safeParse(candidate)
      if (question.success) {
        if (index > 0) {
          logDevelopmentEvent("taxi_exam.extra_questions_ignored", {
            sectionId,
            ignored: parsed.data.questions.length - 1,
          })
        }
        return question.data
      }
      logDevelopmentEvent("taxi_exam.question_invalid", {
        sectionId,
        issues: question.error.issues
          .slice(0, 5)
          .map((issue) => ({ path: issue.path.join("."), message: issue.message })),
      })
    }
    throw new Error("No question in the model response passed validation.")
  }
}

/** Turns a failed generation attempt into an instruction that fixes the next one. */
export function correctionForGenerationError(error: unknown): string | undefined {
  if (error instanceof TaxiExamSourceEvidenceError) {
    return `${error.message} Cite a path from the supplied passages and make the supporting statement say what that passage says. Do not add rules the passages do not state.`
  }
  const message = error instanceof Error ? error.message : String(error)
  if (message.includes("truncated at the output limit")) {
    return "Your previous answer was cut off before it was complete. Keep each rationale to one short sentence and return only the required fields."
  }
  if (
    message.includes("No question in the model response passed validation.") ||
    message.includes("unexpected response shape")
  ) {
    return "Your previous answer did not match the required JSON structure. Return exactly one question with learningObjective, finnish, options (id, finnish, rationale), correctOption and sourceReferences, and include every required key, using null where you have no value."
  }
  if (message.includes("invalid question JSON")) {
    return "Return only the JSON object, with no markdown fences, commentary or extra text."
  }
  if (message.startsWith("Source gap")) {
    return "The supplied passages are the only evidence available for this section. Base the question on them. Do not answer from memory, and report a source gap only if the passages contain nothing about the topic."
  }
  return undefined
}
