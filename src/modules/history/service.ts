import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { db } from "../../core/database/index.js";
import { testSessions, testQuestions, lectures, taxiExamAttempts, taxiExamSets } from "../../core/database/schema.js";

export type HistorySource = "all" | "mine" | "public";

export async function getUserHistory(userId: string, source: HistorySource = "mine") {
  // "mine" is the default so callers that don't pass a filter keep their old,
  // owner-only view (the Lectures dashboard counts a user's own attempts).
  const lectureTestFilter = source === "all"
    ? or(eq(testSessions.userId, userId), eq(testSessions.isDefault, true))
    : source === "public"
      ? eq(testSessions.isDefault, true)
      : and(eq(testSessions.userId, userId), eq(testSessions.isDefault, false));

  const [lectureTests, taxiExamHistory] = await Promise.all([
    db
      .select({
        id: testSessions.id,
        lectureId: testSessions.lectureId,
        lectureName: lectures.name,
        difficulty: testSessions.difficulty,
        subtest: testSessions.subtest,
        status: testSessions.status,
        isDefault: testSessions.isDefault,
        startedAt: testSessions.startedAt,
        completedAt: testSessions.completedAt,
        score: testSessions.score,
      })
      .from(testSessions)
      .leftJoin(lectures, eq(testSessions.lectureId, lectures.id))
      .where(lectureTestFilter)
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
      })
      .from(taxiExamAttempts)
      .innerJoin(taxiExamSets, eq(taxiExamAttempts.setId, taxiExamSets.id))
      .where(eq(taxiExamAttempts.userId, userId))
      .orderBy(desc(taxiExamAttempts.startedAt)),
  ]);

  const sessionIds = lectureTests.map((test) => test.id);
  const questionCounts: { sessionId: string; questionCount: number; answeredCount: number }[] = sessionIds.length === 0
    ? []
    : await db
        .select({
          sessionId: testQuestions.sessionId,
          questionCount: sql<number>`count(*)::int`,
          answeredCount: sql<number>`count(*) filter (where ${testQuestions.userAnswer} is not null and btrim(${testQuestions.userAnswer}) <> '' and ${testQuestions.isSkipped} = false)::int`,
        })
        .from(testQuestions)
        .where(inArray(testQuestions.sessionId, sessionIds))
        .groupBy(testQuestions.sessionId);

  const countsBySession = new Map(questionCounts.map((row) => [row.sessionId, row]));

  return {
    lectureTests: lectureTests.map((test) => ({
      ...test,
      questionCount: countsBySession.get(test.id)?.questionCount ?? 0,
      answeredCount: countsBySession.get(test.id)?.answeredCount ?? 0,
    })),
    taxiExamHistory,
  };
}

export async function deleteUserHistoryItem(
  userId: string,
  type: "lecture-tests" | "taxi-exams",
  id: string,
) {
  const deleted = type === "lecture-tests"
    ? await db
      .delete(testSessions)
      .where(and(eq(testSessions.id, id), eq(testSessions.userId, userId)))
      .returning({ id: testSessions.id })
    : await db
      .delete(taxiExamAttempts)
      .where(and(eq(taxiExamAttempts.id, id), eq(taxiExamAttempts.userId, userId)))
      .returning({ id: taxiExamAttempts.id });

  return deleted.length > 0;
}
