import { and, or, desc, eq, inArray } from "drizzle-orm"
import { db } from "../../../core/database/index.js"
import {
  taxiExamAttempts,
  taxiExamQuestionBank,
  taxiExamSets,
  contentShares,
} from "../../../core/database/schema.js"
import { taxiSetSharedWith } from "../../shares/access.js"
import type { TaxiExamDifficulty, TaxiExamQuestion } from "../questions.js"
import type { ExistingTaxiExamQuestion } from "./duplicate-detector.service.js"
import { getSetRow, finishAttempt, latestAttemptForSet } from "./attempt.service.js"

export async function getTaxiExamSets(userId: string) {
  const sets = await db
    .select({
      id: taxiExamSets.id,
      title: taxiExamSets.title,
      difficulty: taxiExamSets.difficulty,
      provider: taxiExamSets.provider,
      model: taxiExamSets.model,
      questionCount: taxiExamSets.questionCount,
      status: taxiExamSets.status,
      generationStatus: taxiExamSets.generationStatus,
      duplicateWarnings: taxiExamSets.duplicateWarnings,
      semanticDuplicateCheck: taxiExamSets.semanticDuplicateCheck,
      createdAt: taxiExamSets.createdAt,
      acceptedAt: taxiExamSets.acceptedAt,
      ownerId: taxiExamSets.userId,
    })
    .from(taxiExamSets)
    .where(or(eq(taxiExamSets.userId, userId), taxiSetSharedWith(userId, taxiExamSets.id)))
    .orderBy(desc(taxiExamSets.createdAt))
  const acceptedRows = sets.length
    ? await db
        .select({
          setId: taxiExamQuestionBank.sourceSetId,
          questionId: taxiExamQuestionBank.sourceQuestionId,
        })
        .from(taxiExamQuestionBank)
        .where(
          and(
            inArray(
              taxiExamQuestionBank.sourceSetId,
              sets.map((set) => set.id),
            ),
          ),
        )
    : []
  const acceptedBySet = new Map<string, Set<string>>()
  for (const row of acceptedRows) {
    if (!row.setId) continue
    const questionIds = acceptedBySet.get(row.setId) ?? new Set<string>()
    questionIds.add(row.questionId)
    acceptedBySet.set(row.setId, questionIds)
  }

  let attempts = await db
    .select()
    .from(taxiExamAttempts)
    .where(eq(taxiExamAttempts.userId, userId))
    .orderBy(desc(taxiExamAttempts.startedAt))

  const openSetIds = new Set(sets.map((set) => set.id))
  for (const attempt of attempts) {
    if (
      openSetIds.has(attempt.setId) &&
      attempt.status === "in_progress" &&
      attempt.deadlineAt &&
      attempt.deadlineAt <= new Date()
    ) {
      const set = await getSetRow(attempt.setId, userId)
      await finishAttempt(attempt, set.questions as TaxiExamQuestion[])
    }
  }

  attempts = await db
    .select()
    .from(taxiExamAttempts)
    .where(eq(taxiExamAttempts.userId, userId))
    .orderBy(desc(taxiExamAttempts.startedAt))

  const sharedOut = sets.length
    ? await db
        .select({ taxiSetId: contentShares.taxiSetId })
        .from(contentShares)
        .where(
          and(
            eq(contentShares.fromUserId, userId),
            eq(contentShares.status, "accepted"),
            inArray(
              contentShares.taxiSetId,
              sets.map((set) => set.id),
            ),
          ),
        )
    : []
  const sharedSetIds = new Set(sharedOut.map((row) => row.taxiSetId).filter(Boolean) as string[])

  const latestBySet = new Map<string, (typeof attempts)[number]>()
  for (const attempt of attempts) {
    if (!latestBySet.has(attempt.setId)) latestBySet.set(attempt.setId, attempt)
  }

  return sets.map(({ ownerId, ...set }) => ({
    ...set,
    sharedWithMe: ownerId !== userId,
    sharedByMe: sharedSetIds.has(set.id),
    acceptedQuestionCount: acceptedBySet.get(set.id)?.size ?? 0,
    latestAttempt: latestBySet.get(set.id) ?? null,
  }))
}

export async function getTaxiExamSet(setId: string, userId: string) {
  const set = await getSetRow(setId, userId)
  let attempt = await latestAttemptForSet(setId, userId)
  if (attempt?.status === "in_progress" && attempt.deadlineAt && attempt.deadlineAt <= new Date()) {
    await finishAttempt(attempt, set.questions as TaxiExamQuestion[])
    attempt = await latestAttemptForSet(setId, userId)
  }
  const acceptedRows = await db
    .select({ questionId: taxiExamQuestionBank.sourceQuestionId })
    .from(taxiExamQuestionBank)
    .where(eq(taxiExamQuestionBank.sourceSetId, setId))
  const acceptedQuestionIds = acceptedRows.map((row) => row.questionId)
  const [sharedOut] = await db
    .select({ id: contentShares.id })
    .from(contentShares)
    .where(
      and(
        eq(contentShares.taxiSetId, setId),
        eq(contentShares.fromUserId, userId),
        eq(contentShares.status, "accepted"),
      ),
    )
    .limit(1)
  return {
    ...set,
    sharedWithMe: set.userId !== userId,
    sharedByMe: Boolean(sharedOut),
    latestAttempt: attempt,
    acceptedQuestionIds,
    acceptedQuestionCount: acceptedQuestionIds.length,
  }
}

export async function getRecentTaxiQuestions(
  userId: string,
  exceptSetId?: string,
): Promise<ExistingTaxiExamQuestion[]> {
  const [sets, bankRows] = await Promise.all([
    db
      .select({
        id: taxiExamSets.id,
        title: taxiExamSets.title,
        difficulty: taxiExamSets.difficulty,
        questions: taxiExamSets.questions,
      })
      .from(taxiExamSets)
      .where(eq(taxiExamSets.userId, userId))
      .orderBy(desc(taxiExamSets.createdAt))
      .limit(20),
    db
      .select({
        question: taxiExamQuestionBank.question,
        difficulty: taxiExamQuestionBank.difficulty,
      })
      .from(taxiExamQuestionBank)
      .where(eq(taxiExamQuestionBank.status, "published"))
      .orderBy(desc(taxiExamQuestionBank.acceptedAt))
      .limit(300),
  ])

  const personalQuestions = sets
    .filter((set) => set.id !== exceptSetId)
    .flatMap((set) =>
      (set.questions as TaxiExamQuestion[]).map((question) => ({
        topic: question.topic,
        learningObjective: question.learningObjective,
        finnish: question.finnish,
        difficulty: (set.difficulty === "hard" ? "hard" : "normal") as TaxiExamDifficulty,
        setTitle: set.title,
      })),
    )
  const bankQuestions = bankRows.map((row) => {
    const question = row.question as TaxiExamQuestion
    return {
      topic: question.topic,
      learningObjective: question.learningObjective,
      finnish: question.finnish,
      difficulty: (row.difficulty === "hard" ? "hard" : "normal") as TaxiExamDifficulty,
      setTitle: "Shared question bank",
    }
  })

  return [...bankQuestions, ...personalQuestions]
}
