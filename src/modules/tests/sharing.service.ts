import { eq, and, or } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { testSessions, testQuestions } from "../../core/database/schema.js"
import { uniqueCopyName } from "../shares/permissions.js"
import { TestError } from "./errors.js"
import { getTestWithQuestions } from "./sessions.service.js"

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
        skills: source.skills,
        status: "pending",
        templateId: sourceId,
      })
      .returning()

    if (questions.length) {
      await tx.insert(testQuestions).values(
        questions.map((question) => ({
          sessionId: copy.id,
          subtest: question.subtest,
          questionType: question.questionType,
          question: question.question,
          passage: question.passage,
          situation: question.situation,
          options: question.options,
          correctAnswer: question.correctAnswer,
          audioKey: null,
        })),
      )
    }
    return copy
  })
}
