import { eq, and, desc, getTableColumns, or, sql } from "drizzle-orm"
import { z } from "zod"
import { zodResponseFormat } from "openai/helpers/zod"
import type { Response } from "express"
import { db } from "../../core/database/index.js"
import { contentShares, lectures, testSessions, testQuestions, tutorials } from "../../core/database/schema.js"
import { createLLMClient } from "../../core/llm/client.js"
import { LLMClientFactory } from "../../core/llm/factory.js"
import type { CompletionUsage } from "openai/resources/completions"
import { QuestionCounter } from "./question-counter.js"
import { logDevelopmentEvent, logLLMResponse } from "../../core/logging.js"
import { isRateLimitError } from "../../core/llm/models.js"
import { apiKeyFor, getModelList } from "../../core/llm/catalogue.js"
import { playbackUrl } from "../../core/tts/cache.js"
import { ensureAudioKey, warmListeningAudio } from "./audio-warm.js"
import {
  getPromptBuilder,
  buildMixedPrompt,
  buildEvaluationSystemPrompt,
  buildEvaluationPrompt,
  buildReviewSystemPrompt,
} from "../../core/llm/prompts.js"
import type { Subtest, TestDifficulty } from "../../core/llm/prompts.js"
import { SUBTESTS } from "./validation.js"
import type { TestSkill } from "./validation.js"
import { addXP, recordActivity, updateSkillLevel } from "../progress/service.js"
import { verifyLectureAccess } from "../lectures/service.js"
import { generationModels, getUserSettings, ttsVoiceFor } from "../settings/service.js"
import { withoutAnswerLeak } from "./situation.js"
import { uniqueCopyName } from "../shares/permissions.js"
import { lectureSharedWith, sharedByUser, sharedWithUser, testSessionRevoked, testSessionUsable } from "../shares/access.js"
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
  /** Only an "all" test asks for this; a single-skill test already knows its skill. */
  subtest?: string
  passage?: string
  /** Listening only: the Finnish line framing the recording, read before Play. */
  situation?: string
  question: string
  options?: string[]
  correctAnswer: string
}

/**
 * Resolve a correct answer that names an option by letter or number to the option itself.
 *
 * The browser submits the option's full text as the answer, so a `correctAnswer` of "A"
 * could never match and every multiple-choice question scored zero. The prompts now ask
 * for the option text, but models still answer with the letter often enough that the
 * stored question has to be repaired here rather than at scoring time.
 */
function resolveChoiceAnswer(options: string[] | undefined, correctAnswer: string): string {
  const answer = correctAnswer.trim()
  if (!options || options.length === 0) return answer
  if (options.some((option) => option.trim() === answer)) return answer

  const label = /^[(\[]?([A-Za-z0-9])[)\].:]?$/.exec(answer)?.[1]
  if (!label) return answer

  const index = /[0-9]/.test(label) ? Number(label) - 1 : label.toUpperCase().charCodeAt(0) - 65
  return options[index] ?? answer
}

/** Which skill a generated question belongs to, for an "all" test. */
function questionSkill(generated: GeneratedQuestion, sessionSkill: TestSkill): Subtest | null {
  if (sessionSkill !== "all") return null
  const claimed = generated.subtest?.trim().toLowerCase()
  if (claimed && (SUBTESTS as readonly string[]).includes(claimed)) return claimed as Subtest

  // A model that dropped the field still produced a question of some shape; map it to the
  // skill whose prompt asks for that shape so evaluation and progress stay meaningful.
  switch (generated.type) {
    case "fill_blank":
      return "spelling"
    case "open_ended":
      return "writing"
    default:
      return "reading"
  }
}

export async function getLectureContent(userId: string, lectureId: string): Promise<string> {
  const accessible = await verifyLectureAccess(userId, lectureId)
  if (!accessible) {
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

/**
 * The lecture's name with the student's addition after it, which is what a test is
 * called. An empty addition leaves the lecture's name standing alone.
 */
export function composeTestName(lectureName: string, suffix?: string): string {
  const addition = suffix?.trim();
  return addition ? `${lectureName} — ${addition}` : lectureName
}

/**
 * Hooks a streaming caller passes in to follow the run.
 *
 * Without them generation behaves exactly as before, so the plain JSON route is
 * unchanged; with them the model's answer is reported question by question.
 */
export type GenerateTestHooks = {
  onStage?: (stage: "collecting" | "generating" | "saving", model?: string) => void
  /** Questions finished so far. Reset to a lower number when a retry restarts the array. */
  onProgress?: (done: number) => void
  signal?: AbortSignal
}

export async function generateTest(
  userId: string,
  lectureId: string,
  subtest: TestSkill,
  difficulty: TestDifficulty,
  questionCount: number,
  nameSuffix?: string,
  hooks?: GenerateTestHooks,
) {
  const [lecture] = await db
    .select({ name: lectures.name })
    .from(lectures)
    .where(and(
      eq(lectures.id, lectureId),
      // Same three ways in as getUserLectures: own, public, or privately accepted. A
      // recipient generating a test makes a test of their own and changes nothing here.
      or(
        eq(lectures.userId, userId),
        eq(lectures.isDefault, true),
        lectureSharedWith(userId, lectures.id),
      ),
    ))
    .limit(1)
  if (!lecture) {
    throw new TestError("Lecture not found", "LECTURE_NOT_FOUND", 404)
  }

  const name = composeTestName(lecture.name, nameSuffix)

  // Checked before the model is called, not after: generating a test costs seconds and
  // credits, and refusing the name afterwards would waste both.
  const [clash] = await db
    .select({ id: testSessions.id })
    .from(testSessions)
    .where(and(eq(testSessions.userId, userId), eq(testSessions.name, name)))
    .limit(1)
  if (clash) {
    throw new TestError(
      `You already have a test called "${name}". Add something to tell them apart.`,
      "TEST_NAME_TAKEN",
      409,
    )
  }

  const content = await getLectureContent(userId, lectureId)

  // "all" is one call across the five skills, not five calls: a test the student waits
  // for in a dialog cannot afford five round trips.
  const promptBuilder = subtest === "all" ? buildMixedPrompt : getPromptBuilder(subtest)
  const prompt = promptBuilder(content, difficulty, questionCount)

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

  // Through the factory, so the call gets the shared retry, Retry-After handling and
  // 429 backoff. A bare client made generation fail outright on the first rate limit.
  const factory = LLMClientFactory.getInstance()
  const openai = factory.getClient(await apiKeyFor(model))
  hooks?.onStage?.("generating", model)

  // Streamed so the questions can be counted as they arrive, which is the only way the
  // progress bar can show real work rather than a spinner. Still wrapped in
  // executeWithRetry: nothing but the running count reaches the browser mid-stream, so a
  // retry restarts the array safely — unlike evaluateTestStream, which forwards prose.
  let responseId: string | null = null
  let finishReason: string | null = null
  let usage: CompletionUsage | undefined
  let reportedModel = model

  const response = await factory
    .executeWithRetry(
      async () => {
        const counter = new QuestionCounter()
        let text = ""
        hooks?.onProgress?.(0)

        const stream = await openai.chat.completions.create({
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
          stream: true,
          // Streaming drops `usage` from the body unless it is asked for explicitly, and
          // logLLMResponse reports token spend from it.
          stream_options: { include_usage: true },
        }, hooks?.signal ? { signal: hooks.signal } : undefined)

        for await (const chunk of stream) {
          const delta = chunk.choices[0]?.delta?.content
          if (delta) {
            text += delta
            hooks?.onProgress?.(counter.push(delta))
          }
          if (chunk.choices[0]?.finish_reason) finishReason = chunk.choices[0].finish_reason
          if (chunk.usage) usage = chunk.usage
          if (chunk.id) responseId = chunk.id
          if (chunk.model) reportedModel = chunk.model
        }
        return text
      },
      { model, operation: "tests.generate" },
    )
    .catch((error: unknown) => {
      logDevelopmentEvent("llm.request_failed", {
        operation: "tests.generate",
        model,
        error: error instanceof Error ? error.message : String(error),
      })
      throw error
    })

  logLLMResponse({
    operation: "tests.generate",
    model: reportedModel,
    responseId,
    finishReason,
    usage,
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

  hooks?.onStage?.("saving")

  // Create test session
  const [testSession] = await db
    .insert(testSessions)
    .values({
      userId,
      lectureId,
      name,
      subtest,
      difficulty,
      status: "in_progress",
    })
    .returning()

  // Insert questions
  const insertedQuestions = await db
    .insert(testQuestions)
    .values(
      questions.map((q) => ({
        sessionId: testSession.id,
        subtest: questionSkill(q, subtest),
        questionType: q.type,
        question: q.question,
        passage: q.passage || null,
        // Checked rather than trusted: the prompt asks for a framing line that does not
        // answer the question, and a leaking one would spend the student's single attempt.
        situation: withoutAnswerLeak(q.situation, q.options, q.correctAnswer),
        options: q.options || null,
        correctAnswer: resolveChoiceAnswer(q.options, q.correctAnswer),
      }))
    )
    .returning()

  // Recorded now rather than on the first Play, so the student never waits for synthesis.
  // Enqueued and forgotten: the test is already saved and stays usable either way.
  warmListeningAudio({
    userId,
    testName: name,
    questions: insertedQuestions,
    sessionSubtest: subtest,
  })

  return {
    test: testSession,
    questions: insertedQuestions,
  }
}

/** What the examiner returns for one open-ended answer: the prose and the mark. */
const reviewSchema = z.object({
  feedback: z.string().min(1).max(4000),
  score: z.union([z.literal(0), z.literal(1)]),
})

/** Both English readings of one review. */
const feedbackTranslationSchema = z.object({
  logical: z.string().max(4000),
  literal: z.string().max(4000),
})

export type FeedbackTranslation = z.infer<typeof feedbackTranslationSchema>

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
  const [test] = await db
    .select()
    .from(testSessions)
    .where(eq(testSessions.id, testId))
    .limit(1)

  if (!test || test.userId !== userId || await testSessionRevoked(userId, test)) {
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
          max_tokens: 1000,
          messages: [
            { role: "system", content: buildReviewSystemPrompt(skill) },
            {
              role: "user",
              content: buildEvaluationPrompt(
                skill,
                test.difficulty as TestDifficulty,
                question.question,
                answer,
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
  const [test] = await db
    .select()
    .from(testSessions)
    .where(eq(testSessions.id, testId))
    .limit(1)

  if (!test || test.userId !== userId || await testSessionRevoked(userId, test)) {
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
  if (cached) return { translation: cached, cached: true }

  const model = (await getUserSettings(userId)).generateModel
  if (!model) {
    throw new TestError(
      "No model in the catalogue can translate. Pick a generate model in Settings under AI tutor.",
      "NO_MODEL_AVAILABLE",
      409,
    )
  }

  const operation = "tests.translate_feedback"
  const factory = LLMClientFactory.getInstance()
  const client = factory.getClient(await apiKeyFor(model))

  const completion = await factory
    .executeWithRetry(
      () =>
        client.chat.completions.parse({
          model,
          response_format: zodResponseFormat(feedbackTranslationSchema, "feedback_translation"),
          max_tokens: 1200,
          messages: [
            {
              role: "system",
              content: [
                "You translate a Finnish tutor's feedback into English for someone learning Finnish.",
                "Return two translations of the same text:",
                '- "literal": word for word, following the Finnish word order and keeping what the',
                "  case endings actually say, even where the English comes out clumsy. This is what",
                "  shows the learner how the sentence is built, so do not smooth it out.",
                '- "logical": the natural English a fluent speaker would use for the same meaning.',
                "Translate only. Add no notes, no commentary and no new advice.",
              ].join("\n"),
            },
            { role: "user", content: feedback },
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
    throw new TestError("The model could not translate this review.", "TRANSLATION_FAILED", 502)
  }

  await db
    .update(testQuestions)
    .set({ feedbackTranslation: parsed })
    .where(eq(testQuestions.id, questionId))

  return { translation: parsed, cached: false }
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

  if (test.userId !== userId || await testSessionRevoked(userId, test)) {
    throw new TestError("Unauthorized", "UNAUTHORIZED", 403)
  }

  // Null once the source lecture is deleted; the test itself survives that.
  const [lecture] = test.lectureId
    ? await db
      .select({ name: lectures.name })
      .from(lectures)
      .where(eq(lectures.id, test.lectureId))
      .limit(1)
    : []

  const questions = await db
    .select()
    .from(testQuestions)
    .where(eq(testQuestions.sessionId, testId))

  // A copy of a privately shared test keeps its lectureId, and that lecture is not the
  // recipient's to open — so the "Parent lecture" link has to be told not to offer it.
  const canOpenLecture = test.lectureId
    ? await verifyLectureAccess(userId, test.lectureId)
    : false

  const [flags] = await db
    .select({
      sharedWithMe: sharedWithUser(userId, contentShares.testSessionId, testSessions.templateId),
      sharedByMe: sharedByUser(userId, contentShares.testSessionId, testSessions.id),
    })
    .from(testSessions)
    .where(eq(testSessions.id, testId))
    .limit(1)

  return {
    test: { ...test, ...flags },
    lectureName: lecture?.name ?? null,
    canOpenLecture,
    questions,
  }
}

export async function saveAnswers(
  testId: string,
  userId: string,
  answers: Array<{ questionId: string; answer: string } | { questionId: string; skipped: boolean }>
) {
  const [test] = await db
    .select()
    .from(testSessions)
    .where(eq(testSessions.id, testId))
    .limit(1)

  if (!test) {
    throw new TestError("Test not found", "TEST_NOT_FOUND", 404)
  }

  if (test.userId !== userId || await testSessionRevoked(userId, test)) {
    throw new TestError("Unauthorized", "UNAUTHORIZED", 403)
  }

  for (const entry of answers) {
    const questionId = entry.questionId
    const changes = "answer" in entry
      ? { userAnswer: entry.answer, isSkipped: false }
      : entry.skipped
        ? {
            userAnswer: null,
            isSkipped: true,
            score: null,
            feedback: null,
            feedbackTranslation: null,
          }
        : { isSkipped: false }

    await db
      .update(testQuestions)
      .set(changes)
      .where(
        and(
          eq(testQuestions.id, questionId),
          eq(testQuestions.sessionId, testId)
        )
      )
  }

  return { success: true }
}

export async function retakeTest(testId: string, userId: string) {
  const [test] = await db
    .select()
    .from(testSessions)
    .where(eq(testSessions.id, testId))
    .limit(1)

  if (!test || test.userId !== userId || await testSessionRevoked(userId, test)) {
    throw new TestError("Test not found", "TEST_NOT_FOUND", 404)
  }

  await db.transaction(async (tx) => {
    await tx
      .update(testSessions)
      .set({
        status: "in_progress",
        startedAt: new Date(),
        completedAt: null,
        score: null,
      })
      .where(eq(testSessions.id, testId))

    await tx
      .update(testQuestions)
      .set({
        userAnswer: null,
        isSkipped: false,
        score: null,
        feedback: null,
        feedbackTranslation: null,
      })
      .where(eq(testQuestions.sessionId, testId))
  })

  return { success: true }
}

export async function retryTestQuestion(testId: string, questionId: string, userId: string) {
  const [test] = await db
    .select()
    .from(testSessions)
    .where(eq(testSessions.id, testId))
    .limit(1)

  if (!test || test.userId !== userId || await testSessionRevoked(userId, test)) {
    throw new TestError("Test not found", "TEST_NOT_FOUND", 404)
  }

  const [question] = await db
    .select({ id: testQuestions.id })
    .from(testQuestions)
    .where(and(eq(testQuestions.id, questionId), eq(testQuestions.sessionId, testId)))
    .limit(1)

  if (!question) {
    throw new TestError("Question not found", "QUESTION_NOT_FOUND", 404)
  }

  await db.transaction(async (tx) => {
    await tx
      .update(testQuestions)
      .set({
        userAnswer: null,
        isSkipped: false,
        score: null,
        feedback: null,
        feedbackTranslation: null,
      })
      .where(and(eq(testQuestions.id, questionId), eq(testQuestions.sessionId, testId)))

    await tx
      .update(testSessions)
      .set({ status: "in_progress", completedAt: null, score: null })
      .where(eq(testSessions.id, testId))
  })

  return { success: true }
}

/**
 * The user's own tests, plus any admin template they have not taken yet.
 *
 * A template they have already started is left out, because their own copy of it is
 * already in the list and is the one holding their answers.
 */
export async function getUserTests(userId: string, lectureId?: string) {
  // A session answered under a share that has since been revoked is left out: the row
  // and its answers stay, but it is not theirs to open while the sharer has taken the
  // test back. A copy of a *public* template has no share row and is never affected.
  const own = await db
    .select({
      ...getTableColumns(testSessions),
      // A session the viewer answers under somebody's share, and one they have shared
      // out. "With me" matches on templateId, because the share names the original.
      sharedWithMe: sharedWithUser(userId, contentShares.testSessionId, testSessions.templateId),
      sharedByMe: sharedByUser(userId, contentShares.testSessionId, testSessions.id),
    })
    .from(testSessions)
    .where(and(
      lectureId
        ? and(eq(testSessions.userId, userId), eq(testSessions.lectureId, lectureId))
        : eq(testSessions.userId, userId),
      testSessionUsable(userId),
    ))
    .orderBy(desc(testSessions.startedAt))

  // Public templates carry the same shape so the two lists stay one type; a template is
  // public, which is the opposite of privately shared.
  const templates = await db
    .select({
      ...getTableColumns(testSessions),
      sharedWithMe: sql<boolean>`false`,
      sharedByMe: sql<boolean>`false`,
    })
    .from(testSessions)
    .where(lectureId
      ? and(eq(testSessions.isDefault, true), eq(testSessions.lectureId, lectureId))
      : eq(testSessions.isDefault, true))
    .orderBy(desc(testSessions.startedAt))

  const taken = new Set(own.map((test) => test.templateId).filter(Boolean))
  return [...own, ...templates.filter((t) => t.userId !== userId && !taken.has(t.id))]
}

/**
 * Admin only: start or stop sharing this test with every user.
 *
 * Turning sharing off leaves the copies people already took alone — those are their own
 * records. It only stops the test being offered to anyone new.
 */
export async function setTestShared(testId: string, isDefault: boolean) {
  const [updated] = await db
    .update(testSessions)
    .set({ isDefault })
    .where(eq(testSessions.id, testId))
    .returning()
  if (!updated) {
    throw new TestError("Test not found", "TEST_NOT_FOUND", 404)
  }
  return updated
}

/**
 * Give this user their own copy of an admin template, and return it.
 *
 * The `isDefault` guard is this path's whole authorisation: the template is public, so
 * anyone signed in may take it. A privately shared test does not come through here — the
 * recipient is handed their copy the moment they accept, by `copyTestForUser` below.
 */
export async function startSharedTest(templateId: string, userId: string) {
  const [template] = await db
    .select({ id: testSessions.id, userId: testSessions.userId })
    .from(testSessions)
    .where(and(eq(testSessions.id, templateId), eq(testSessions.isDefault, true)))
    .limit(1)
  if (!template) {
    throw new TestError("Test not found", "TEST_NOT_FOUND", 404)
  }
  return copyTestForUser(templateId, userId)
}

/**
 * Copy one test, questions and all, into a session of this user's own.
 *
 * The copy carries the questions and nothing else: userAnswer, score and feedback start
 * empty, so one person's attempt can never be seen or overwritten by another. Copying the
 * same source twice reopens the copy they already have rather than making a second.
 *
 * **Authorisation is the caller's.** Both callers have already established it — a public
 * template above, an accepted private share in `shares/service.ts` — and this function
 * checks none of its own.
 *
 * `lectureId` is carried over even when the recipient cannot open that lecture. Nothing
 * access-checks it (`getTestWithQuestions` reads only its name, which `name` already
 * embeds), and keeping it means the link is right if that lecture is later shared too.
 */
export async function copyTestForUser(sourceId: string, userId: string) {
  const [source] = await db
    .select()
    .from(testSessions)
    .where(eq(testSessions.id, sourceId))
    .limit(1)
  if (!source) {
    throw new TestError("Test not found", "TEST_NOT_FOUND", 404)
  }
  if (source.userId === userId) return source

  const [existing] = await db
    .select()
    .from(testSessions)
    .where(and(eq(testSessions.userId, userId), eq(testSessions.templateId, sourceId)))
    .limit(1)
  if (existing) return existing

  const questions = await db
    .select()
    .from(testQuestions)
    .where(eq(testQuestions.sessionId, sourceId))

  // (userId, name) is unique, so a recipient who already has a test of this name would
  // otherwise get a constraint error instead of the test.
  const mine = await db
    .select({ name: testSessions.name })
    .from(testSessions)
    .where(eq(testSessions.userId, userId))
  const name = uniqueCopyName(source.name, new Set(mine.map((row) => row.name)))

  return db.transaction(async (tx) => {
    const [copy] = await tx
      .insert(testSessions)
      .values({
        userId,
        lectureId: source.lectureId,
        name,
        difficulty: source.difficulty,
        subtest: source.subtest,
        status: "pending",
        templateId: sourceId,
      })
      .returning()

    if (questions.length) {
      await tx.insert(testQuestions).values(questions.map((question) => ({
        sessionId: copy.id,
        subtest: question.subtest,
        questionType: question.questionType,
        question: question.question,
        passage: question.passage,
        situation: question.situation,
        options: question.options,
        correctAnswer: question.correctAnswer,
        // Same Finnish passage, so the cached audio is reusable; answers are not copied.
        audioKey: question.audioKey,
      })))
    }
    return copy
  })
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

  if (test.userId !== userId || await testSessionRevoked(userId, test)) {
    throw new TestError("Unauthorized", "UNAUTHORIZED", 403)
  }

  if (test.status === "completed") {
    throw new TestError("Test already completed", "TEST_ALREADY_COMPLETED", 400)
  }

  const questions = await db
    .select()
    .from(testQuestions)
    .where(eq(testQuestions.sessionId, testId))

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
        ? question.score ?? 0
        : scoreQuestion(question.questionType, question.correctAnswer, question.userAnswer)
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

  // 50 for finishing, 10 per correct answer. The second addXP here paid the per-answer
  // bonus twice, because `completed.score` and `correctCount` are the same number.
  await addXP(userId, 50 + correctCount * 10)
  await recordActivity(userId)

  // An "all" test feeds every skill it actually covered, not a skill called "all".
  const skills: Subtest[] = test.subtest === "all"
    ? [...new Set(questions.map((question) => question.subtest).filter((skill): skill is Subtest => skill !== null))]
    : [test.subtest as Subtest]
  for (const skill of skills) {
    await updateSkillLevel(userId, skill)
  }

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

  if (test.userId !== userId || await testSessionRevoked(userId, test)) {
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
        // Cached by API key. Not wrapped in executeWithRetry: a retry after the first
        // chunk has reached the browser would append a second answer to the first.
        const client = LLMClientFactory.getInstance().getClient(await apiKeyFor(model))
        feedback = await streamEvaluation(
          client,
          model,
          // On an "all" test the session says "all", which would make the examiner
          // prompt read "Evaluate this all answer"; the question knows its own skill.
          (question.subtest as Subtest | null) ?? (test.subtest as Subtest),
          test.difficulty as TestDifficulty,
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
        content: buildEvaluationPrompt(subtest, difficulty, question, userAnswer),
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

  if (!test || test.userId !== userId || await testSessionRevoked(userId, test)) {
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

/**
 * A playable URL for a listening question's script.
 *
 * The engine reads the passage from the database rather than taking text from the
 * browser: synthesis costs CPU, so letting a client post arbitrary text would hand it a
 * way to spend the engine's time at will. Only a listening question has audio — the
 * other skills either show their passage or have none.
 */
export async function questionAudio(testId: string, questionId: string, userId: string) {
  const [test] = await db
    .select()
    .from(testSessions)
    .where(eq(testSessions.id, testId))
    .limit(1)

  if (!test || test.userId !== userId || await testSessionRevoked(userId, test)) {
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

  const skill = (question.subtest as string | null) ?? test.subtest
  if (skill !== "listening") {
    throw new TestError("This question has no audio", "QUESTION_NOT_LISTENING", 400)
  }

  if (!question.passage?.trim()) {
    throw new TestError("This question has no script to play", "QUESTION_NO_PASSAGE", 404)
  }

  // The passage goes in with its speaker labels: `core/tts/` reads them to give each
  // speaker its own voice, and strips them so they are never spoken. The stored passage
  // and the transcript the student can reveal keep them, so a dialogue still reads as
  // two speakers on screen.
  //
  // Normally this is already recorded — generation warms a test's listening questions —
  // and then it is only a key comparison and a signature. Synthesis here is the fallback
  // for a question whose warm failed, or whose voice has since changed in Settings.
  const voice = await ttsVoiceFor(userId)
  const { key, cached } = await ensureAudioKey(question, voice)

  return { url: await playbackUrl(key), cached }
}
