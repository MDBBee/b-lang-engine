import { eq, and } from "drizzle-orm"
import type { Response } from "express"
import { db } from "../../core/database/index.js"
import { testSessions, testQuestions } from "../../core/database/schema.js"
import { createLLMClient } from "../../core/llm/client.js"
import { LLMClientFactory } from "../../core/llm/factory.js"
import { logDevelopmentEvent, logLLMResponse } from "../../core/logging.js"
import { isRateLimitError } from "../../core/llm/models.js"
import { apiKeyFor } from "../../core/llm/catalogue.js"
import { buildEvaluationSystemPrompt, buildEvaluationPrompt } from "../../core/llm/prompts.js"
import type { EvaluationReference } from "../../core/llm/prompts.js"
import type { Subtest, TestDifficulty } from "../../core/llm/prompts.js"
import { addXP, recordActivity, updateSkillLevel } from "../progress/service.js"
import { generationModels } from "../settings/service.js"
import { testSessionRevoked } from "../shares/access.js"
import { TestError } from "./errors.js"
import { isReviewable } from "./review.service.js"
import { isHeardSkill } from "./validation.js"

function scoreQuestion(
  questionType: string,
  correctAnswer: string,
  userAnswer: string | null,
): number {
  if (!userAnswer) return 0

  switch (questionType) {
    case "multiple_choice":
    case "true_false":
      return userAnswer.trim() === correctAnswer.trim() ? 1 : 0
    case "fill_blank":
      return userAnswer.trim().toLowerCase() === correctAnswer.trim().toLowerCase() ? 1 : 0
    case "open_ended":
      return 0
    default:
      return 0
  }
}

export async function completeTest(testId: string, userId: string) {
  const [test] = await db.select().from(testSessions).where(eq(testSessions.id, testId)).limit(1)

  if (!test) {
    throw new TestError("Test not found", "TEST_NOT_FOUND", 404)
  }

  if (test.userId !== userId || (await testSessionRevoked(userId, test))) {
    throw new TestError("Unauthorized", "UNAUTHORIZED", 403)
  }

  if (test.status === "completed") {
    throw new TestError("Test already completed", "TEST_ALREADY_COMPLETED", 400)
  }

  const questions = await db.select().from(testQuestions).where(eq(testQuestions.sessionId, testId))

  // A test finishes only once every question has an answer and a mark. The gate lives
  // here as well as in the UI, so it holds for anything calling the API directly.
  const unanswered = questions.filter((q) => !q.userAnswer?.trim() && !q.isSkipped)
  if (unanswered.length > 0) {
    throw new TestError(
      `Answer every question first — ${unanswered.length} of ${questions.length} still have no answer.`,
      "TEST_INCOMPLETE_ANSWERS",
      400,
    )
  }

  // An open-ended answer has no correct string to compare against, so its mark comes from
  // a review. Until the student asks for one, the question is unscored and the test is not
  // finished. Everything else is scored below, against its correct answer.
  const unreviewed = questions.filter(
    (q) => !q.isSkipped && isReviewable(q.questionType) && q.feedback === null,
  )
  if (unreviewed.length > 0) {
    throw new TestError(
      `Review every answer first — ${unreviewed.length} of ${questions.length} have not been reviewed.`,
      "TEST_UNREVIEWED_ANSWERS",
      400,
    )
  }

  let totalScore = 0
  let correctCount = 0

  for (const question of questions) {
    // A reviewed question already carries the examiner's mark; re-scoring it here would
    // replace that with the 0 `scoreQuestion` gives every open-ended answer.
    const score = question.isSkipped
      ? 0
      : isReviewable(question.questionType)
        ? (question.score ?? 0)
        : scoreQuestion(question.questionType, question.correctAnswer, question.userAnswer)
    totalScore += score
    if (score === 1) correctCount++

    await db.update(testQuestions).set({ score }).where(eq(testQuestions.id, question.id))
  }

  const [completed] = await db
    .update(testSessions)
    .set({
      status: "completed",
      completedAt: new Date(),
      score: totalScore,
    })
    .where(eq(testSessions.id, testId))
    .returning()

  // 50 for finishing, 10 per correct answer. The second addXP here paid the per-answer
  // bonus twice, because `completed.score` and `correctCount` are the same number.
  await addXP(userId, 50 + correctCount * 10)
  await recordActivity(userId)

  // An "all" test feeds every skill it actually covered, not a skill called "all".
  const skills: Subtest[] =
    test.subtest === "all"
      ? [
          ...new Set(
            questions
              .map((question) => question.subtest)
              .filter((skill): skill is Subtest => skill !== null),
          ),
        ]
      : [test.subtest as Subtest]
  for (const skill of skills) {
    await updateSkillLevel(userId, skill)
  }

  return { success: true, score: completed.score! }
}

export async function evaluateTestStream(
  testId: string,
  userId: string,
  res: Response,
): Promise<void> {
  const [test] = await db.select().from(testSessions).where(eq(testSessions.id, testId)).limit(1)

  if (!test) {
    throw new TestError("Test not found", "TEST_NOT_FOUND", 404)
  }

  if (test.userId !== userId || (await testSessionRevoked(userId, test))) {
    throw new TestError("Unauthorized", "UNAUTHORIZED", 403)
  }

  if (test.status !== "completed") {
    throw new TestError("Test must be completed first", "TEST_NOT_COMPLETED", 400)
  }

  const questions = await db
    .select()
    .from(testQuestions)
    .where(
      and(
        eq(testQuestions.sessionId, testId),
        eq(testQuestions.questionType, "open_ended"),
        eq(testQuestions.isSkipped, false),
      ),
    )

  if (questions.length === 0) {
    throw new TestError("No evaluable questions", "TEST_NO_EVALUABLE_QUESTIONS", 400)
  }

  res.setHeader("Content-Type", "text/event-stream")
  res.setHeader("Cache-Control", "no-cache")
  res.setHeader("Connection", "keep-alive")

  // Evaluating an answer is generated feedback, not chat, so it follows the generate model.
  const models = await generationModels(userId, "evaluation")

  for (let i = 0; i < questions.length; i++) {
    const question = questions[i]

    res.write(
      `event: progress\ndata: ${JSON.stringify({
        questionIndex: i,
        total: questions.length,
        questionId: question.id,
      })}\n\n`,
    )

    let feedback = ""
    // On an "all" test the session says "all", which would make the examiner prompt read
    // "Evaluate this all answer"; the question knows its own skill.
    const skill = (question.subtest as Subtest | null) ?? (test.subtest as Subtest)

    for (const model of models) {
      try {
        // Cached by API key. Not wrapped in executeWithRetry: a retry after the first
        // chunk has reached the browser would append a second answer to the first.
        const client = LLMClientFactory.getInstance().getClient(await apiKeyFor(model))
        feedback = await streamEvaluation(
          client,
          model,
          skill,
          test.difficulty as TestDifficulty,
          question.question,
          question.userAnswer || "",
          res,
          // A heard question is marked against what was said, not against its wording
          // alone. Withheld on every other skill, so a writing prompt that carries a
          // passage is not described to the examiner as a recording.
          isHeardSkill(skill)
            ? { passage: question.passage, reference: question.correctAnswer }
            : undefined,
        )

        await db.update(testQuestions).set({ feedback }).where(eq(testQuestions.id, question.id))

        break
      } catch (error) {
        if (isRateLimitError(error)) {
          res.write(
            `event: warning\ndata: ${JSON.stringify({
              message: `Model ${model} rate limited, trying next...`,
            })}\n\n`,
          )
          continue
        }
        // The response is already streaming, so the route's JSON error handler cannot
        // run: an SSE error event is the only way the browser hears about this at all,
        // instead of the stream going quiet mid-answer.
        return failStream(res, error instanceof Error ? error.message : "Evaluation failed")
      }
    }

    if (!feedback) {
      return failStream(res, "Every model failed to evaluate this answer.")
    }
  }

  res.write(`event: done\ndata: ${JSON.stringify({ success: true })}\n\n`)
  res.end()
}

/** Report a failure that happened after the SSE headers went out, then close the stream. */
function failStream(res: Response, message: string): void {
  res.write(`event: error\ndata: ${JSON.stringify({ error: message })}\n\n`)
  res.end()
}

async function streamEvaluation(
  client: ReturnType<typeof createLLMClient>,
  model: string,
  subtest: Subtest,
  difficulty: TestDifficulty,
  question: string,
  userAnswer: string,
  res: Response,
  context?: EvaluationReference,
): Promise<string> {
  const stream = await client.chat.completions
    .create({
      model,
      messages: [
        {
          role: "system",
          content: buildEvaluationSystemPrompt(subtest),
        },
        {
          role: "user",
          content: buildEvaluationPrompt(subtest, difficulty, question, userAnswer, context),
        },
      ],
      stream: true,
      max_tokens: 1000,
    })
    .catch((error: unknown) => {
      logDevelopmentEvent("llm.request_failed", {
        operation: "tests.evaluate",
        model,
        error: error instanceof Error ? error.message : String(error),
      })
      throw error
    })

  let feedback = ""
  let finishReason: string | null = null

  try {
    for await (const chunk of stream) {
      finishReason = chunk.choices[0]?.finish_reason ?? finishReason
      const content = chunk.choices[0]?.delta?.content
      if (content) {
        feedback += content
        res.write(`event: feedback\ndata: ${JSON.stringify({ chunk: content })}\n\n`)
      }
    }
  } catch (error) {
    logLLMResponse({
      operation: "tests.evaluate",
      model,
      finishReason,
      content: feedback,
      partial: true,
      error: error instanceof Error ? error.message : String(error),
    })
    throw error
  }

  logLLMResponse({
    operation: "tests.evaluate",
    model,
    finishReason,
    content: feedback,
  })
  return feedback
}

/**
 * Correct one question in the student's own test.
 *
 * Scoped to a test the caller owns, and refused once the test is scored — editing the
 * correct answer after the fact would leave `testSessions.score` describing a question
 * that no longer exists. A missing test and someone else's test are the same 404, so
 * the response never confirms a test exists.
 */
