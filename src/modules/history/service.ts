import { and, desc, eq } from "drizzle-orm";
import { db } from "../../core/database/index.js";
import { testSessions, lectures, taxiExamAttempts, taxiExamSets } from "../../core/database/schema.js";

export async function getUserHistory(userId: string) {
  const [lectureTests, taxiExamHistory] = await Promise.all([
    db
      .select({
        id: testSessions.id,
        lectureId: testSessions.lectureId,
        lectureName: lectures.name,
        level: testSessions.level,
        subtest: testSessions.subtest,
        status: testSessions.status,
        startedAt: testSessions.startedAt,
        completedAt: testSessions.completedAt,
        score: testSessions.score,
      })
      .from(testSessions)
      .leftJoin(lectures, eq(testSessions.lectureId, lectures.id))
      .where(eq(testSessions.userId, userId))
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

  return { lectureTests, taxiExamHistory };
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
