import { eq, and } from "drizzle-orm"
import type { Response } from "express"
import { keepAlive } from "../../core/http/keep-alive.js"
import { db } from "../../core/database/index.js"
import { testSessions, testQuestions } from "../../core/database/schema.js"
import { createLLMClient } from "../../core/llm/client.js"
import { describeModelFailure } from "../../core/llm/failure.js"
import { LLMClientFactory } from "../../core/llm/factory.js"
import { logDevelopmentEvent, logLLMResponse } from "../../core/logging.js"
import { isRateLimitError } from "../../core/llm/models.js"
import { apiKeyFor } from "../../core/llm/catalogue.js"
import { buildEvaluationSystemPrompt, buildEvaluationPrompt } from "../../core/llm/test-prompts.js"
import type { EvaluationReference, Subtest, TestDifficulty } from "../../core/llm/test-prompts.js"
import { spendAllowance } from "../limits/service.js"
import { addXP, recordActivity, updateSkillLevel } from "../progress/service.js"
import { generationModels, thinkingFor } from "../settings/service.js"
import type { ThinkingEffort } from "../settings/service.js"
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

  const unanswered = questions.filter((q) => !q.userAnswer?.trim() && !q.isSkipped)
  if (unanswered.length > 0) {
    throw new TestError(
      `Answer every question first — ${unanswered.length} of ${questions.length} still have no answer.`,
      "TEST_INCOMPLETE_ANSWERS",
      400,
    )
  }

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

  await addXP(userId, 50 + correctCount * 10)
  await recordActivity(userId)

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

  await spendAllowance(userId, "review")

  res.setHeader("Content-Type", "text/event-stream")
  res.setHeader("Cache-Control", "no-cache")
  res.setHeader("Connection", "keep-alive")
  keepAlive(res)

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

    const effort = await thinkingFor(userId, "generate")
    let feedback = ""
    let failure = "No model is available to evaluate this answer."
    const skill = (question.subtest as Subtest | null) ?? (test.subtest as Subtest)

    for (const model of models) {
      try {
        const client = LLMClientFactory.getInstance().getClient(await apiKeyFor(model))
        feedback = await streamEvaluation(
          client,
          model,
          effort,
          skill,
          test.difficulty as TestDifficulty,
          question.question,
          question.userAnswer || "",
          res,
          isHeardSkill(skill)
            ? { passage: question.passage, reference: question.correctAnswer }
            : undefined,
        )

        await db.update(testQuestions).set({ feedback }).where(eq(testQuestions.id, question.id))

        break
      } catch (error) {
        failure = describeModelFailure(model, error).message
        if (isRateLimitError(error)) {
          res.write(
            `event: warning\ndata: ${JSON.stringify({
              message: failure,
            })}\n\n`,
          )
          continue
        }
        return failStream(res, failure)
      }
    }

    if (!feedback) {
      return failStream(res, failure)
    }
  }

  res.write(`event: done\ndata: ${JSON.stringify({ success: true })}\n\n`)
  res.end()
}

function failStream(res: Response, message: string): void {
  res.write(`event: error\ndata: ${JSON.stringify({ error: message })}\n\n`)
  res.end()
}

async function streamEvaluation(
  client: ReturnType<typeof createLLMClient>,
  model: string,
  effort: ThinkingEffort,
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
      reasoning_effort: effort,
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
