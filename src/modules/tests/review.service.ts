import { eq, and, or } from "drizzle-orm"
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
} from "../../core/llm/prompts.js"
import type { Subtest, TestDifficulty } from "../../core/llm/prompts.js"
import { getUserSettings, translationModels } from "../settings/service.js"
import { testSessionRevoked } from "../shares/access.js"
import { TestError } from "./errors.js"
import { isHeardSkill } from "./validation.js"

const reviewSchema = z.object({
  feedback: z.string().min(1).max(4000),
  score: z.union([z.literal(0), z.literal(1)]),
})

/** Both English readings of one review. `literal` first — see `TRANSLATION_READINGS_RULE`. */
const feedbackTranslationSchema = z.object({
  literal: z.string().max(4000),
  logical: z.string().max(4000),
})

export type FeedbackTranslation = z.infer<typeof feedbackTranslationSchema>

/**
 * The budget for one review or one translation of it.
 *
 * Both answers are small — three or four sentences, or two English readings of them,
 * perhaps 400 tokens. 1000 and 1200 were set against that figure and were the wrong
 * numbers for the same reason `tutorials/translation.service.ts` documents in detail:
 * OpenRouter counts reasoning tokens against `max_tokens`, and every model eligible for
 * this task reasons at length, because no free OpenRouter model is both non-reasoning
 * and JSON-schema capable. Measured there on real content, the reasoning ran from 924 to
 * 11116 tokens for 560-1026 tokens of answer, and the same input measured at both 6236
 * and 12142 — so a cap near the expected cost is a coin flip, which is exactly how this
 * surfaced: one review translated, the next did not.
 *
 * The cap is also missed in the worst way. `.parse()` raises `LengthFinishReasonError`
 * while the model is still reasoning, before a single character of the answer exists, so
 * nothing arrives truncated — it arrives as a 500 the error handler masks as "Something
 * went wrong on our side". A ceiling is not a bill: the reasoning is charged whether or
 * not the cap lets it finish, so the old number only bought a failure that still cost
 * money. 8000 is ~20x the answer and under every eligible model's own completion limit.
 */
const MAX_REVIEW_TOKENS = 8000

/** Only an open-ended answer needs a tutor's judgement; the rest compare to a string. */
export function isReviewable(questionType: string): boolean {
  return questionType === "open_ended"
}

/**
 * Review one answer while the test is still being taken.
 *
 * Separate from `evaluateTestStream`, which judges a whole finished test. This runs on a
 * test in progress, one question at a time, and settles that question's score as well as
 * its feedback, because completeTest will not finish a test with an unscored question.
 *
 * Not streamed: the mark and the prose arrive together as structured output, which is
 * simpler than parsing a score out of a token stream and cannot deliver half of itself.
 */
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

  const skill = (question.subtest as Subtest | null) ?? (test.subtest as Subtest)
  const operation = "tests.review_question"
  const factory = LLMClientFactory.getInstance()
  const client = factory.getClient(await apiKeyFor(model))

  const completion = await factory
    .executeWithRetry(
      () =>
        client.chat.completions.parse({
          model,
          response_format: zodResponseFormat(reviewSchema, "test_question_review"),
          max_tokens: MAX_REVIEW_TOKENS,
          messages: [
            { role: "system", content: buildReviewSystemPrompt(skill) },
            {
              role: "user",
              content: buildEvaluationPrompt(
                skill,
                test.difficulty as TestDifficulty,
                question.question,
                answer,
                // Only a heard question: telling the examiner "WHAT THE STUDENT HEARD"
                // about a writing prompt that happens to carry a passage would have it
                // mark a reply against text that was never played.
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

  // A fresh review clears any earlier translation, which would otherwise be the English of
  // feedback the student can no longer see.
  const [updated] = await db
    .update(testQuestions)
    .set({ feedback: parsed.feedback, score: parsed.score, feedbackTranslation: null })
    .where(eq(testQuestions.id, questionId))
    .returning()

  return { question: updated }
}

/**
 * The English of one review, in both readings, translated once and then cached.
 *
 * The lesson translator batches dozens of markdown blocks and keys a cache on a content
 * hash because a lesson is long and expensive. A review is three or four sentences, so one
 * request returning both readings is the right shape here.
 */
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

  // The `translation` task's own pool, not the generate model: a review's English may
  // come from a different model than the questions do, which is what
  // `app_settings.translateModel` exists for. The user's choice is first in the list.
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
  const factory = LLMClientFactory.getInstance()
  let lastError: unknown = null

  for (const model of models) {
    const parsed = await translateOnce(factory, model, feedback, operation).catch(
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

    // Named only when the student's own choice was not the one that answered. The view
    // says so rather than letting a silent substitution look like the chosen model's work.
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

/** One model's attempt. Null when it answered with nothing the schema accepts. */
async function translateOnce(
  factory: LLMClientFactory,
  model: string,
  feedback: string,
  operation: string,
): Promise<FeedbackTranslation | null> {
  const client = factory.getClient(await apiKeyFor(model))
  const completion = await factory.executeWithRetry(
    () =>
      client.chat.completions.parse({
        model,
        response_format: zodResponseFormat(feedbackTranslationSchema, "feedback_translation"),
        max_tokens: MAX_REVIEW_TOKENS,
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
