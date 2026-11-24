import { eq, and, desc } from "drizzle-orm"
import type { Response } from "express"
import { db } from "../../core/database/index.js"
import { testSessions, testQuestions, tutorials } from "../../core/database/schema.js"
import { createLLMClient } from "../../core/llm/client.js"
import { logDevelopmentEvent, logLLMResponse } from "../../core/logging.js"
import { isRateLimitError } from "../../core/llm/models.js"
import { apiKeyFor, getModelList } from "../../core/llm/catalogue.js"
import { getPromptBuilder, buildEvaluationSystemPrompt, buildEvaluationPrompt } from "../../core/llm/prompts.js"
import type { Subtest, YKILevel } from "../../core/llm/prompts.js"
import { addXP, recordActivity, updateSkillLevel } from "../progress/service.js"
import { verifyLectureOwnership } from "../lectures/service.js"
import { generationModels, getUserSettings } from "../settings/service.js"
import type { UpdateTestQuestionInput } from "./validation.js"

export class TestError extends Error {
  constructor(
    message: string,
    public code: string,
    public status: number = 400
  ) {
    super(message)
    this.name = "TestError"
  }
}

interface GeneratedQuestion {
  type: "multiple_choice" | "true_false" | "open_ended" | "fill_blank"
  passage?: string
  question: string
  options?: string[]
  correctAnswer: string
}

export async function getLectureContent(userId: string, lectureId: string): Promise<string> {
  const owns = await verifyLectureOwnership(userId, lectureId)
  if (!owns) {
    throw new TestError("Lecture not found", "LECTURE_NOT_FOUND", 404)
  }

  const [tutorial] = await db
    .select()
    .from(tutorials)
    .where(eq(tutorials.lectureId, lectureId))
    .limit(1)

  if (!tutorial) {
    throw new TestError(
      "Tutorial must be generated before creating tests",
      "TEST_TUTORIAL_REQUIRED",
      400
    )
  }

  return tutorial.content
}

export async function generateTest(
  userId: string,
  lectureId: string,
  subtest: Subtest,
  level: YKILevel,
  questionCount: number
) {
  const content = await getLectureContent(userId, lectureId)

  // Build prompt
  const promptBuilder = getPromptBuilder(subtest)
  const prompt = promptBuilder(content, level, questionCount)

  // The user's generation model from settings, resolved against the catalogue by
  // getUserSettings. It was hardcoded to `openrouter/free`, which survived that model
  // being deleted from the catalogue and ignored the user's choice entirely.
  const model = (await getUserSettings(userId)).generateModel
  if (!model) {
    throw new TestError(
      "No model in the catalogue can generate tests. Pick a generate model in Settings under AI tutor.",
      "NO_MODEL_AVAILABLE",
      409,
    )
  }

  const openai = createLLMClient(await apiKeyFor(model))
  const completion = await openai.chat.completions.create({
    model,
    messages: [
      {
        role: "system",
        content: "You are a Finnish language test generator. Always respond with valid JSON only, no markdown formatting.",
      },
      {
        role: "user",
        content: prompt,
      },
    ],
    temperature: 0.7,
  }).catch((error: unknown) => {
    logDevelopmentEvent("llm.request_failed", {
      operation: "tests.generate",
      model,
      error: error instanceof Error ? error.message : String(error),
    })
    throw error
  })

  const choice = completion.choices[0]
  const response = choice?.message?.content ?? null
  logLLMResponse({
    operation: "tests.generate",
    model: completion.model,
    responseId: completion.id,
    finishReason: choice?.finish_reason ?? null,
    usage: completion.usage,
    content: response,
  })
  if (!response) {
    throw new TestError("Failed to generate test questions", "TEST_GENERATION_FAILED", 500)
  }

  // Parse JSON response
  let questions: GeneratedQuestion[]
  try {
    // Remove markdown code blocks if present
    const cleanedResponse = response.replace(/```json\n?|\n?```/g, "").trim()
    questions = JSON.parse(cleanedResponse)
  } catch (error) {
    throw new TestError("Failed to parse test questions", "TEST_PARSE_FAILED", 500)
  }

  if (!Array.isArray(questions) || questions.length === 0) {
    throw new TestError("Generated questions are invalid", "TEST_INVALID_QUESTIONS", 500)
  }

  // Create test session
  const [testSession] = await db
    .insert(testSessions)
    .values({
      userId,
      lectureId,
      subtest,
      level,
      status: "in_progress",
    })
    .returning()

  // Insert questions
  const insertedQuestions = await db
    .insert(testQuestions)
    .values(
      questions.map((q) => ({
        sessionId: testSession.id,
        questionType: q.type,
        question: q.question,
        passage: q.passage || null,
        options: q.options || null,
        correctAnswer: q.correctAnswer,
      }))
    )
    .returning()

  return {
    test: testSession,
    questions: insertedQuestions,
  }
}

export async function getTestWithQuestions(testId: string, userId: string) {
  const [test] = await db
    .select()
    .from(testSessions)
    .where(eq(testSessions.id, testId))
    .limit(1)

  if (!test) {
    throw new TestError("Test not found", "TEST_NOT_FOUND", 404)
  }

  if (test.userId !== userId) {
    throw new TestError("Unauthorized", "UNAUTHORIZED", 403)
  }

  const questions = await db
    .select()
    .from(testQuestions)
    .where(eq(testQuestions.sessionId, testId))

  return { test, questions }
}

export async function saveAnswers(
  testId: string,
  userId: string,
  answers: Array<{ questionId: string; answer: string }>
) {
  const [test] = await db
    .select()
    .from(testSessions)
    .where(eq(testSessions.id, testId))
    .limit(1)

  if (!test) {
    throw new TestError("Test not found", "TEST_NOT_FOUND", 404)
  }

  if (test.userId !== userId) {
    throw new TestError("Unauthorized", "UNAUTHORIZED", 403)
  }

  // Update each answer
  for (const { questionId, answer } of answers) {
    await db
      .update(testQuestions)
      .set({ userAnswer: answer })
      .where(
        and(
          eq(testQuestions.id, questionId),
          eq(testQuestions.sessionId, testId)
        )
      )
  }

  return { success: true }
}

export async function getUserTests(userId: string, lectureId?: string) {
  const condition = lectureId
    ? and(eq(testSessions.userId, userId), eq(testSessions.lectureId, lectureId))
    : eq(testSessions.userId, userId)

  const tests = await db
    .select()
    .from(testSessions)
    .where(condition)
    .orderBy(desc(testSessions.startedAt))

  return tests
}

function scoreQuestion(questionType: string, correctAnswer: string, userAnswer: string | null): number {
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
  const [test] = await db
    .select()
    .from(testSessions)
    .where(eq(testSessions.id, testId))
    .limit(1)

  if (!test) {
    throw new TestError("Test not found", "TEST_NOT_FOUND", 404)
  }

  if (test.userId !== userId) {
    throw new TestError("Unauthorized", "UNAUTHORIZED", 403)
  }

  if (test.status === "completed") {
    throw new TestError("Test already completed", "TEST_ALREADY_COMPLETED", 400)
  }

  const questions = await db
    .select()
    .from(testQuestions)
    .where(eq(testQuestions.sessionId, testId))

  const hasAnswers = questions.some((q) => q.userAnswer !== null)
  if (!hasAnswers) {
    throw new TestError("No answers saved", "TEST_NO_ANSWERS", 400)
  }

  let totalScore = 0
  let correctCount = 0

  for (const question of questions) {
    const score = scoreQuestion(question.questionType, question.correctAnswer, question.userAnswer)
    totalScore += score
    if (score === 1) correctCount++

    await db
      .update(testQuestions)
      .set({ score })
      .where(eq(testQuestions.id, question.id))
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

  await addXP(userId, 50 + (completed.score! * 10))
  await addXP(userId, correctCount * 10)
  await recordActivity(userId)
  await updateSkillLevel(userId, test.subtest as Subtest)

  return { success: true, score: completed.score! }
}

export async function evaluateTestStream(
  testId: string,
  userId: string,
  res: Response
): Promise<void> {
  const [test] = await db
    .select()
    .from(testSessions)
    .where(eq(testSessions.id, testId))
    .limit(1)

  if (!test) {
    throw new TestError("Test not found", "TEST_NOT_FOUND", 404)
  }

  if (test.userId !== userId) {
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
        eq(testQuestions.questionType, "open_ended")
      )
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
      })}\n\n`
    )

    let feedback = ""

    for (const model of models) {
      try {
        const client = createLLMClient(await apiKeyFor(model))
        feedback = await streamEvaluation(
          client,
          model,
          test.subtest as Subtest,
          test.level as YKILevel,
          question.question,
          question.userAnswer || "",
          res
        )

        await db
          .update(testQuestions)
          .set({ feedback })
          .where(eq(testQuestions.id, question.id))

        break
      } catch (error) {
        if (isRateLimitError(error)) {
          res.write(
            `event: warning\ndata: ${JSON.stringify({
              message: `Model ${model} rate limited, trying next...`,
            })}\n\n`
          )
          continue
        }
        throw error
      }
    }

    if (!feedback) {
      throw new TestError("All models failed to evaluate", "TEST_EVALUATION_FAILED", 500)
    }
  }

  res.write(`event: done\ndata: ${JSON.stringify({ success: true })}\n\n`)
  res.end()
}

async function streamEvaluation(
  client: ReturnType<typeof createLLMClient>,
  model: string,
  subtest: Subtest,
  level: YKILevel,
  question: string,
  userAnswer: string,
  res: Response
): Promise<string> {
  const stream = await client.chat.completions.create({
    model,
    messages: [
      {
        role: "system",
        content: buildEvaluationSystemPrompt(subtest),
      },
      {
        role: "user",
        content: buildEvaluationPrompt(subtest, level, question, userAnswer),
      },
    ],
    stream: true,
    max_tokens: 1000,
  }).catch((error: unknown) => {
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
        res.write(
          `event: feedback\ndata: ${JSON.stringify({ chunk: content })}\n\n`
        )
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
export async function updateTestQuestion(
  testId: string,
  questionId: string,
  userId: string,
  changes: UpdateTestQuestionInput
) {
  const [test] = await db
    .select()
    .from(testSessions)
    .where(eq(testSessions.id, testId))
    .limit(1)

  if (!test || test.userId !== userId) {
    throw new TestError("Test not found", "TEST_NOT_FOUND", 404)
  }

  if (test.status === "completed") {
    throw new TestError(
      "This test is already scored, so its questions can no longer be changed.",
      "TEST_COMPLETED",
      409
    )
  }

  const [question] = await db
    .update(testQuestions)
    .set(changes)
    .where(and(eq(testQuestions.id, questionId), eq(testQuestions.sessionId, testId)))
    .returning()

  if (!question) {
    throw new TestError("Question not found", "QUESTION_NOT_FOUND", 404)
  }

  return { question }
}
