import { eq, and, desc, getTableColumns, or, sql } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { contentShares, lectures, testSessions, testQuestions } from "../../core/database/schema.js"
import { playbackUrl, storeFinnishAudio, testAudioKeyFor } from "../../core/tts/cache.js"
import { ensureAudioKey, warmListeningAudio } from "./audio-warm.js"
import { forgetUnusedAudio } from "./audio-cleanup.js"
import { verifyLectureAccess } from "../lectures/service.js"
import { ttsVoiceFor } from "../settings/service.js"
import {
  sharedByUser,
  sharedWithUser,
  testSessionRevoked,
  testSessionUsable,
} from "../shares/access.js"
import type { UpdateTestQuestionInput } from "./validation.js"
import { TestError } from "./errors.js"
import { comprehensionParagraphs, isComprehensionSkill, isHeardSkill } from "./validation.js"

export async function getTestWithQuestions(testId: string, userId: string) {
  const [test] = await db.select().from(testSessions).where(eq(testSessions.id, testId)).limit(1)

  if (!test) {
    throw new TestError("Test not found", "TEST_NOT_FOUND", 404)
  }

  if (test.userId !== userId || (await testSessionRevoked(userId, test))) {
    throw new TestError("Unauthorized", "UNAUTHORIZED", 403)
  }

  const [lecture] = test.lectureId
    ? await db
        .select({ name: lectures.name })
        .from(lectures)
        .where(eq(lectures.id, test.lectureId))
        .limit(1)
    : []

  const questions = await db.select().from(testQuestions).where(eq(testQuestions.sessionId, testId))

  const canOpenLecture = test.lectureId ? await verifyLectureAccess(userId, test.lectureId) : false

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
  answers: Array<{ questionId: string; answer: string } | { questionId: string; skipped: boolean }>,
) {
  const [test] = await db.select().from(testSessions).where(eq(testSessions.id, testId)).limit(1)

  if (!test) {
    throw new TestError("Test not found", "TEST_NOT_FOUND", 404)
  }

  if (test.userId !== userId || (await testSessionRevoked(userId, test))) {
    throw new TestError("Unauthorized", "UNAUTHORIZED", 403)
  }

  for (const entry of answers) {
    const questionId = entry.questionId
    const changes =
      "answer" in entry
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
      .where(and(eq(testQuestions.id, questionId), eq(testQuestions.sessionId, testId)))
  }

  return { success: true }
}

export async function retakeTest(testId: string, userId: string) {
  const [test] = await db.select().from(testSessions).where(eq(testSessions.id, testId)).limit(1)

  if (!test || test.userId !== userId || (await testSessionRevoked(userId, test))) {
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

export async function regenerateTestAudio(testId: string, userId: string) {
  const [test] = await db.select().from(testSessions).where(eq(testSessions.id, testId)).limit(1)

  if (!test || test.userId !== userId || (await testSessionRevoked(userId, test))) {
    throw new TestError("Test not found", "TEST_NOT_FOUND", 404)
  }

  const questions = await db.select().from(testQuestions).where(eq(testQuestions.sessionId, testId))

  const voice = await ttsVoiceFor(userId)
  const staleKeys = questions.map((question) => question.audioKey)
  const paragraphKeys = questions
    .filter((question) => isComprehensionSkill(question.subtest ?? test.subtest))
    .flatMap((question) =>
      comprehensionParagraphs(question.passage).map((paragraph) =>
        testAudioKeyFor(testId, paragraph, voice),
      ),
    )

  await db.update(testQuestions).set({ audioKey: null }).where(eq(testQuestions.sessionId, testId))

  await forgetUnusedAudio([...staleKeys, ...paragraphKeys])

  warmListeningAudio({
    userId,
    testName: test.name,
    questions: questions.map((question) => ({ ...question, audioKey: null })),
    sessionSubtest: test.subtest,
  })

  return { success: true }
}

export async function retryTestQuestion(testId: string, questionId: string, userId: string) {
  const [test] = await db.select().from(testSessions).where(eq(testSessions.id, testId)).limit(1)

  if (!test || test.userId !== userId || (await testSessionRevoked(userId, test))) {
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

export async function getUserTests(userId: string, lectureId?: string) {
  const own = await db
    .select({
      ...getTableColumns(testSessions),
      sharedWithMe: sharedWithUser(userId, contentShares.testSessionId, testSessions.templateId),
      sharedByMe: sharedByUser(userId, contentShares.testSessionId, testSessions.id),
    })
    .from(testSessions)
    .where(
      and(
        lectureId
          ? and(eq(testSessions.userId, userId), eq(testSessions.lectureId, lectureId))
          : eq(testSessions.userId, userId),
        testSessionUsable(userId),
      ),
    )
    .orderBy(desc(testSessions.startedAt))

  const templates = await db
    .select({
      ...getTableColumns(testSessions),
      sharedWithMe: sql<boolean>`false`,
      sharedByMe: sql<boolean>`false`,
    })
    .from(testSessions)
    .where(
      lectureId
        ? and(eq(testSessions.isDefault, true), eq(testSessions.lectureId, lectureId))
        : eq(testSessions.isDefault, true),
    )
    .orderBy(desc(testSessions.startedAt))

  const taken = new Set(own.map((test) => test.templateId).filter(Boolean))
  return [...own, ...templates.filter((t) => t.userId !== userId && !taken.has(t.id))]
}

export async function updateTestQuestion(
  testId: string,
  questionId: string,
  userId: string,
  changes: UpdateTestQuestionInput,
  isAdmin: boolean,
) {
  const [test] = await db.select().from(testSessions).where(eq(testSessions.id, testId)).limit(1)

  if (!test || test.userId !== userId || (await testSessionRevoked(userId, test))) {
    throw new TestError("Test not found", "TEST_NOT_FOUND", 404)
  }

  if (test.isDefault && !isAdmin) {
    throw new TestError(
      "Only an admin can edit a test that is shared with everyone.",
      "TEST_PUBLIC_ADMIN_ONLY",
      403,
    )
  }

  if (test.status === "completed") {
    throw new TestError(
      "This test is already scored, so its questions can no longer be changed.",
      "TEST_COMPLETED",
      409,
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

export async function questionAudio(
  testId: string,
  questionId: string,
  userId: string,
  paragraph?: number,
) {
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

  const skill = (question.subtest as string | null) ?? test.subtest
  if (!isHeardSkill(skill)) {
    throw new TestError("This question has no audio", "QUESTION_NOT_LISTENING", 400)
  }

  if (!question.passage?.trim()) {
    throw new TestError("This question has no script to play", "QUESTION_NO_PASSAGE", 404)
  }

  const voice = await ttsVoiceFor(userId)

  if (paragraph !== undefined) {
    const paragraphs = comprehensionParagraphs(question.passage)
    const text = paragraphs[paragraph]
    if (!text) {
      throw new TestError("This question has no such paragraph", "PARAGRAPH_NOT_FOUND", 404)
    }
    const key = testAudioKeyFor(testId, text, voice)
    return { url: await playbackUrl(await storeFinnishAudio(text, voice, key)), cached: false }
  }

  const { key, cached } = await ensureAudioKey(question, voice)

  return { url: await playbackUrl(key), cached }
}
