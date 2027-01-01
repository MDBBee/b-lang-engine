import { eq, and } from "drizzle-orm"
import { z } from "zod"
import { zodResponseFormat } from "openai/helpers/zod"
import { db } from "../../core/database/index.js"
import { testSessions, testQuestions } from "../../core/database/schema.js"
import { LLMClientFactory } from "../../core/llm/factory.js"
import { logDevelopmentEvent, logLLMResponse } from "../../core/logging.js"
import { apiKeyFor } from "../../core/llm/catalogue.js"
import {
  buildEvaluationPrompt,
  buildReviewSystemPrompt,
  TRANSLATION_READINGS_RULE,
} from "../../core/llm/test-prompts.js"
import type { Subtest, TestDifficulty } from "../../core/llm/test-prompts.js"
import { getUserSettings, translationModels, thinkingFor } from "../settings/service.js"
import type { ThinkingEffort } from "../settings/service.js"
import { testSessionRevoked } from "../shares/access.js"
import { spendAllowance } from "../limits/service.js"
import { TestError } from "./errors.js"
import { isHeardSkill } from "./validation.js"

const reviewSchema = z.object({
  feedback: z.string().min(1).max(4000),
  score: z.union([z.literal(0), z.literal(1)]),
})

const feedbackTranslationSchema = z.object({
  literal: z.string().max(4000),
  logical: z.string().max(4000),
})

export type FeedbackTranslation = z.infer<typeof feedbackTranslationSchema>

const MAX_REVIEW_TOKENS = 8000

export function isReviewable(questionType: string): boolean {
  return questionType === "open_ended"
}

export async function reviewQuestion(testId: string, questionId: string, userId: string) {
  const [test] = await db.select().from(testSessions).where(eq(testSessions.id, testId)).limit(1)

  if (!test || test.userId !== userId || (await testSessionRevoked(userId, test))) {
    throw new TestError("Test not found", "TEST_NOT_FOUND", 404)
  }

  if (test.status === "completed") {
    throw new TestError(
      "This test is already finished, so its answers can no longer be reviewed.",
      "TEST_COMPLETED",
      409,
    )
  }

  const [question] = await db
    .select()
    .from(testQuestions)
    .where(and(eq(testQuestions.id, questionId), eq(testQuestions.sessionId, testId)))
    .limit(1)

  if (!question) {
    throw new TestError("Question not found", "QUESTION_NOT_FOUND", 404)
  }

  if (!isReviewable(question.questionType)) {
    throw new TestError(
      "This question is scored against its correct answer, so there is nothing to review.",
      "QUESTION_NOT_REVIEWABLE",
      400,
    )
  }

  const answer = question.userAnswer?.trim()
  if (!answer) {
    throw new TestError(
      "Answer this question before asking for a review.",
      "QUESTION_NOT_ANSWERED",
      400,
    )
  }

  const model = (await getUserSettings(userId)).generateModel
  if (!model) {
    throw new TestError(
      "No model in the catalogue can review answers. Pick a generate model in Settings under AI tutor.",
      "NO_MODEL_AVAILABLE",
      409,
    )
  }

  await spendAllowance(userId, "review")

  const skill = (question.subtest as Subtest | null) ?? (test.subtest as Subtest)
  const operation = "tests.review_question"
  const factory = LLMClientFactory.getInstance()
  const client = factory.getClient(await apiKeyFor(model))

  const effort = await thinkingFor(userId, "generate")

  const completion = await factory
    .executeWithRetry(
      () =>
        client.chat.completions.parse({
          model,
          response_format: zodResponseFormat(reviewSchema, "test_question_review"),
          max_tokens: MAX_REVIEW_TOKENS,
          reasoning_effort: effort,
          messages: [
            { role: "system", content: buildReviewSystemPrompt(skill) },
            {
              role: "user",
              content: buildEvaluationPrompt(
                skill,
                test.difficulty as TestDifficulty,
                question.question,
                answer,
                isHeardSkill(skill)
                  ? { passage: question.passage, reference: question.correctAnswer }
                  : undefined,
              ),
            },
          ],
        }),
      { model, operation },
    )
    .catch((error: unknown) => {
      logDevelopmentEvent("llm.request_failed", {
        operation,
        model,
        error: error instanceof Error ? error.message : String(error),
      })
      throw error
    })

  const parsed = completion.choices[0]?.message?.parsed
  logLLMResponse({
    operation,
    model: completion.model,
    responseId: completion.id,
    finishReason: completion.choices[0]?.finish_reason ?? null,
    usage: completion.usage,
    content: parsed ? JSON.stringify(parsed) : null,
  })

  if (!parsed) {
    throw new TestError("The model could not review this answer.", "REVIEW_FAILED", 502)
  }

  const [updated] = await db
    .update(testQuestions)
    .set({ feedback: parsed.feedback, score: parsed.score, feedbackTranslation: null })
    .where(eq(testQuestions.id, questionId))
    .returning()

  return { question: updated }
}

export async function translateFeedback(testId: string, questionId: string, userId: string) {
  const [test] = await db.select().from(testSessions).where(eq(testSessions.id, testId)).limit(1)

  if (!test || test.userId !== userId || (await testSessionRevoked(userId, test))) {
    throw new TestError("Test not found", "TEST_NOT_FOUND", 404)
  }

  const [question] = await db
    .select()
    .from(testQuestions)
    .where(and(eq(testQuestions.id, questionId), eq(testQuestions.sessionId, testId)))
    .limit(1)

  if (!question) {
    throw new TestError("Question not found", "QUESTION_NOT_FOUND", 404)
  }

  const feedback = question.feedback
  if (!feedback) {
    throw new TestError(
      "This answer has not been reviewed yet, so there is nothing to translate.",
      "FEEDBACK_MISSING",
      400,
    )
  }

  const cached = question.feedbackTranslation as FeedbackTranslation | null
  if (cached) return { translation: cached, cached: true, fallback: null }

  const models = await translationModels(userId)
  if (models.length === 0) {
    throw new TestError(
      "No model in the catalogue can translate. Translation needs a model that returns " +
        "JSON schema; an admin can add one under Settings \u2192 LLM models.",
      "NO_MODEL_AVAILABLE",
      409,
    )
  }

  const operation = "tests.translate_feedback"
  const translateEffort = await thinkingFor(userId, "translate")
  const factory = LLMClientFactory.getInstance()
  let lastError: unknown = null

  for (const model of models) {
    const parsed = await translateOnce(factory, model, feedback, operation, translateEffort).catch(
      (error: unknown) => {
        logDevelopmentEvent("llm.request_failed", {
          operation,
          model,
          error: error instanceof Error ? error.message : String(error),
        })
        lastError = error
        return null
      },
    )
    if (!parsed) continue

    await db
      .update(testQuestions)
      .set({ feedbackTranslation: parsed })
      .where(eq(testQuestions.id, questionId))

    const fallback = model === models[0] ? null : { chosen: models[0], used: model }
    return { translation: parsed, cached: false, fallback }
  }

  logDevelopmentEvent("llm.chain_exhausted", {
    operation,
    tried: models.length,
    error: lastError instanceof Error ? lastError.message : String(lastError),
  })
  throw new TestError(
    `No model could translate this review — ${models.length} were tried.`,
    "TRANSLATION_FAILED",
    502,
  )
}

async function translateOnce(
  factory: LLMClientFactory,
  model: string,
  feedback: string,
  operation: string,
  effort: ThinkingEffort,
): Promise<FeedbackTranslation | null> {
  const client = factory.getClient(await apiKeyFor(model))
  const completion = await factory.executeWithRetry(
    () =>
      client.chat.completions.parse({
        model,
        response_format: zodResponseFormat(feedbackTranslationSchema, "feedback_translation"),
        max_tokens: MAX_REVIEW_TOKENS,
        reasoning_effort: effort,
        messages: [
          {
            role: "system",
            content: [
              "You translate a Finnish tutor's feedback into English for someone learning Finnish.",
              TRANSLATION_READINGS_RULE,
              "",
              "Translate only. Add no notes, no commentary and no new advice.",
            ].join("\n"),
          },
          { role: "user", content: feedback },
        ],
      }),
    { model, operation },
  )

  const parsed = completion.choices[0]?.message?.parsed
  logLLMResponse({
    operation,
    model: completion.model,
    responseId: completion.id,
    finishReason: completion.choices[0]?.finish_reason ?? null,
    usage: completion.usage,
    content: parsed ? JSON.stringify(parsed) : null,
  })
  return parsed ?? null
}
