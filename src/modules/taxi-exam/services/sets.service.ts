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
import { getSetRow, finishAttempt, latestAttemptForSet } from "./attempt-rows.js"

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
            // Only include rows with non-null sourceSetId
          ),
        )
    : []
  const acceptedBySet = new Map<string, Set<string>>()
  for (const row of acceptedRows) {
    if (!row.setId) continue // Skip rows without source set
    const questionIds = acceptedBySet.get(row.setId) ?? new Set<string>()
    questionIds.add(row.questionId)
    acceptedBySet.set(row.setId, questionIds)
  }

  let attempts = await db
    .select()
    .from(taxiExamAttempts)
    .where(eq(taxiExamAttempts.userId, userId))
    .orderBy(desc(taxiExamAttempts.startedAt))

  for (const attempt of attempts) {
    if (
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

  // Which of these sets this user has an accepted share out on. One query rather than a
  // correlated subquery per row, since the ids are already in hand.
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

  // Answered here rather than handing the browser an owner id to compare against
  // itself: the library has no session of its own. The two names match the lecture and
  // test lists, so one badge component reads all three.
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
  // Said on the set screen as well as the library card: a shared exam can be taken away
  // between one visit and the next, so the page itself has to admit whose it is.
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

/**
 * Save validated questions to the shared bank, dropping repeats.
 *
 * Two guards, both plain string comparisons so a save costs no model tokens: the
 * stem key across the whole bank, and the question tail within one section and
 * difficulty.
 */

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
