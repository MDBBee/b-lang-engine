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

  // Null once the source lecture is deleted; the test itself survives that.
  const [lecture] = test.lectureId
    ? await db
        .select({ name: lectures.name })
        .from(lectures)
        .where(eq(lectures.id, test.lectureId))
        .limit(1)
    : []

  const questions = await db.select().from(testQuestions).where(eq(testQuestions.sessionId, testId))

  // A copy of a privately shared test keeps its lectureId, and that lecture is not the
  // recipient's to open — so the "Parent lecture" link has to be told not to offer it.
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

/**
 * Throws this test's recordings away and records them again.
 *
 * For a test whose audio is wrong rather than missing - a garbled synthesis, or a voice
 * changed in Settings that the student wants applied now rather than on next play. Ordinary
 * playback never needs this: `ensureAudioKey` already re-records when the voice changes.
 *
 * The order is load-bearing and each step fails the other way round:
 *
 * 1. Read the keys, then NULL them and commit. `forgetUnusedAudio` refuses to delete a key
 *    a surviving row still names, so a delete attempted before the commit sees this test's
 *    own rows and keeps every object.
 * 2. Delete only then - and paragraph clips with it. Those are in no column (see
 *    `audio-warm.ts#warmParagraphs`), so they have to be recomputed to be named at all;
 *    left behind they would keep playing while the whole-passage player changed.
 * 3. Warm last. Synthesis HEADs before it works, so warming before the delete would find
 *    the old object and keep it.
 */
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

  // `audioKey: null` because these rows were read BEFORE the update above, so they still
  // carry the keys just deleted. `ensureAudioKey` compares the stored key against the one
  // it would build, and an unchanged voice builds the same key - it would answer "already
  // recorded" about an object that is no longer there, and every Play would 404 to the
  // device voice.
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
    .where(
      and(
        lectureId
          ? and(eq(testSessions.userId, userId), eq(testSessions.lectureId, lectureId))
          : eq(testSessions.userId, userId),
        testSessionUsable(userId),
      ),
    )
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
    .where(
      lectureId
        ? and(eq(testSessions.isDefault, true), eq(testSessions.lectureId, lectureId))
        : eq(testSessions.isDefault, true),
    )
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

  // A published template is public content, so only an admin may change its questions —
  // the same rule `canManageTutorial` applies to a published lecture.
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

/**
 * A playable URL for a listening question's script.
 *
 * The engine reads the passage from the database rather than taking text from the
 * browser: synthesis costs CPU, so letting a client post arbitrary text would hand it a
 * way to spend the engine's time at will. Only a heard question has audio — the other
 * skills either show their passage or have none.
 */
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

  // The passage goes in with its speaker labels: `core/tts/` reads them to give each
  // speaker its own voice, and strips them so they are never spoken. The stored passage
  // and the transcript the student can reveal keep them, so a dialogue still reads as
  // two speakers on screen.
  //
  // Normally this is already recorded — generation warms a test's listening questions —
  // and then it is only a key comparison and a signature. Synthesis here is the fallback
  // for a question whose warm failed, or whose voice has since changed in Settings.
  const voice = await ttsVoiceFor(userId)

  // A comprehension text has a player on the whole passage and one on each paragraph, so
  // the browser names which it wants. The paragraph clips are not stored in `audioKey` —
  // that column holds one key and the whole passage has the claim on it — so their key is
  // rebuilt here from the same text, which finds the stored object without synthesising.
  // Out-of-range is a 404 rather than a silent fall back to the whole text:
  // a paragraph player that quietly reads all four is worse than one that says it cannot.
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
