import { and, desc, eq, inArray, not, or, sql } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import {
  contentShares,
  testSessions,
  testQuestions,
  lectures,
  taxiExamAttempts,
  taxiExamSets,
} from "../../core/database/schema.js"
import {
  sharedByUser,
  sharedWithUser,
  taxiSetSharedWith,
  testSessionUsable,
} from "../shares/access.js"
import { forgetUnusedAudio } from "../tests/audio-cleanup.js"

/**
 * Which slice of history to return.
 *
 * "mine" is what the viewer made themselves — deliberately **not** "everything on my
 * account", because a test answered under somebody's private share is also theirs by that
 * reading, and it belongs under "private" instead. "private" is both directions of a
 * live private share: given to them, and given by them.
 */
export type HistorySource = "all" | "mine" | "public" | "private"

export async function getUserHistory(userId: string, source: HistorySource = "mine") {
  // "mine" is the default so callers that don't pass a filter keep their old,
  // owner-only view (the Lectures dashboard counts a user's own attempts).
  const sharedWithMe = sharedWithUser(userId, contentShares.testSessionId, testSessions.templateId)
  const sharedByMe = sharedByUser(userId, contentShares.testSessionId, testSessions.id)

  const lectureTestFilter =
    source === "all"
      ? or(eq(testSessions.userId, userId), eq(testSessions.isDefault, true))
      : source === "public"
        ? eq(testSessions.isDefault, true)
        : source === "private"
          ? and(eq(testSessions.userId, userId), or(sharedWithMe, sharedByMe))
          : // "mine" means what they made: a session answered under somebody else's share is
            // theirs to answer but not theirs, and it is listed under "private".
            and(
              eq(testSessions.userId, userId),
              eq(testSessions.isDefault, false),
              not(sharedWithMe),
            )

  const setSharedWithMe = sharedWithUser(userId, contentShares.taxiSetId, taxiExamSets.id)
  const setSharedByMe = sharedByUser(userId, contentShares.taxiSetId, taxiExamSets.id)

  const [lectureTests, taxiExamHistory] = await Promise.all([
    db
      .select({
        id: testSessions.id,
        lectureId: testSessions.lectureId,
        lectureName: lectures.name,
        // The test's own name, which is all a scenario test has: it was built from a
        // situation the student described and there is no lecture to name it after.
        name: testSessions.name,
        difficulty: testSessions.difficulty,
        subtest: testSessions.subtest,
        // Selected beside it because this query names its columns: without it every mixed
        // test in the history reads as "All skills".
        skills: testSessions.skills,
        status: testSessions.status,
        isDefault: testSessions.isDefault,
        // Whether this row is the student's copy of a template. Carried so a surface can
        // tell an original from a copy, which `notShareable` refuses as NOT_ORIGINAL.
        templateId: testSessions.templateId,
        startedAt: testSessions.startedAt,
        completedAt: testSessions.completedAt,
        score: testSessions.score,
        sharedWithMe,
        sharedByMe,
      })
      .from(testSessions)
      .leftJoin(lectures, eq(testSessions.lectureId, lectures.id))
      // A session whose share has been revoked drops out of the history too: leaving it
      // listed would offer a link that refuses to open.
      .where(and(lectureTestFilter, testSessionUsable(userId)))
      .orderBy(desc(testSessions.startedAt)),

    db
      .select({
        id: taxiExamAttempts.id,
        setId: taxiExamAttempts.setId,
        setTitle: taxiExamSets.title,
        questionCount: taxiExamSets.questionCount,
        status: taxiExamAttempts.status,
        currentQuestionIndex: taxiExamAttempts.currentQuestionIndex,
        correctCount: taxiExamAttempts.correctCount,
        startedAt: taxiExamAttempts.startedAt,
        finishedAt: taxiExamAttempts.finishedAt,
        sharedWithMe: setSharedWithMe,
        sharedByMe: setSharedByMe,
      })
      .from(taxiExamAttempts)
      .innerJoin(taxiExamSets, eq(taxiExamAttempts.setId, taxiExamSets.id))
      // The same for an attempt on somebody else's set: the attempt row survives a
      // revoke, but the set behind it no longer opens, so it is not listed.
      .where(
        and(
          eq(taxiExamAttempts.userId, userId),
          or(eq(taxiExamSets.userId, userId), taxiSetSharedWith(userId, taxiExamSets.id)),
          // A taxi attempt is never public, so "public" asks for none of them, and "private"
          // asks only for attempts on a set somebody shared either way.
          source === "public"
            ? sql`false`
            : source === "private"
              ? or(setSharedWithMe, setSharedByMe)
              : source === "mine"
                ? not(setSharedWithMe)
                : sql`true`,
        ),
      )
      .orderBy(desc(taxiExamAttempts.startedAt)),
  ])

  const sessionIds = lectureTests.map((test) => test.id)
  const questionCounts: { sessionId: string; questionCount: number; answeredCount: number }[] =
    sessionIds.length === 0
      ? []
      : await db
          .select({
            sessionId: testQuestions.sessionId,
            questionCount: sql<number>`count(*)::int`,
            answeredCount: sql<number>`count(*) filter (where ${testQuestions.userAnswer} is not null and btrim(${testQuestions.userAnswer}) <> '' and ${testQuestions.isSkipped} = false)::int`,
          })
          .from(testQuestions)
          .where(inArray(testQuestions.sessionId, sessionIds))
          .groupBy(testQuestions.sessionId)

  const countsBySession = new Map(questionCounts.map((row) => [row.sessionId, row]))

  return {
    lectureTests: lectureTests.map((test) => ({
      ...test,
      questionCount: countsBySession.get(test.id)?.questionCount ?? 0,
      answeredCount: countsBySession.get(test.id)?.answeredCount ?? 0,
    })),
    taxiExamHistory,
  }
}

export async function deleteUserHistoryItem(
  userId: string,
  type: "lecture-tests" | "taxi-exams",
  id: string,
) {
  if (type === "taxi-exams") {
    const deleted = await db
      .delete(taxiExamAttempts)
      .where(and(eq(taxiExamAttempts.id, id), eq(taxiExamAttempts.userId, userId)))
      .returning({ id: taxiExamAttempts.id })
    return deleted.length > 0
  }

  // The recordings this session's listening questions point at, read before the cascade
  // takes the rows. They are content-addressed and shared, so `forgetUnusedAudio` is what
  // decides whether each one may actually go.
  const audioKeys = await db
    .select({ audioKey: testQuestions.audioKey })
    .from(testQuestions)
    .innerJoin(testSessions, eq(testQuestions.sessionId, testSessions.id))
    .where(and(eq(testSessions.id, id), eq(testSessions.userId, userId)))

  const deleted = await db
    .delete(testSessions)
    .where(and(eq(testSessions.id, id), eq(testSessions.userId, userId)))
    .returning({ id: testSessions.id })
  if (deleted.length === 0) return false

  await forgetUnusedAudio(audioKeys.map((row) => row.audioKey))
  return true
}
