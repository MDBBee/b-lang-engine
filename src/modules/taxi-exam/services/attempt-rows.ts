import { randomInt } from "node:crypto"
import { and, or, desc, eq } from "drizzle-orm"
import { db } from "../../../core/database/index.js"
import { taxiExamAttempts, taxiExamSets } from "../../../core/database/schema.js"
import { taxiSetSharedWith } from "../../shares/access.js"
import type { TaxiExamAnswer, TaxiExamQuestion } from "../questions.js"
import { TaxiExamError } from "../errors.js"

export async function getSetRow(setId: string, userId: string) {
  const [set] = await db
    .select()
    .from(taxiExamSets)
    .where(
      and(
        eq(taxiExamSets.id, setId),
        or(eq(taxiExamSets.userId, userId), taxiSetSharedWith(userId, taxiExamSets.id)),
      ),
    )
    .limit(1)
  if (!set) throw new TaxiExamError("Taxi exam set not found.", 404, "SET_NOT_FOUND")
  return set
}

export async function getAttemptRow(attemptId: string, userId: string) {
  const [attempt] = await db
    .select()
    .from(taxiExamAttempts)
    .where(and(eq(taxiExamAttempts.id, attemptId), eq(taxiExamAttempts.userId, userId)))
    .limit(1)
  if (!attempt) throw new TaxiExamError("Taxi exam attempt not found.", 404, "ATTEMPT_NOT_FOUND")
  return attempt
}

export async function finishAttempt(
  attempt: typeof taxiExamAttempts.$inferSelect,
  questions: TaxiExamQuestion[],
) {
  const answers = (attempt.answers ?? {}) as Record<string, TaxiExamAnswer>
  const correctCount = questions.filter(
    (question) =>
      !answers[question.id]?.skipped && answers[question.id]?.optionId === question.correctOption,
  ).length
  const finishedAt = new Date()

  const [updated] = await db
    .update(taxiExamAttempts)
    .set({
      status: "completed",
      correctCount,
      finishedAt,
      deadlineAt: null,
      pausedAt: null,
      remainingSeconds: null,
      updatedAt: finishedAt,
    })
    .where(eq(taxiExamAttempts.id, attempt.id))
    .returning()

  return updated
}

export async function latestAttemptForSet(setId: string, userId: string) {
  const [attempt] = await db
    .select()
    .from(taxiExamAttempts)
    .where(and(eq(taxiExamAttempts.setId, setId), eq(taxiExamAttempts.userId, userId)))
    .orderBy(desc(taxiExamAttempts.startedAt))
    .limit(1)
  return attempt ?? null
}

export function shuffle<T>(items: T[]) {
  for (let index = items.length - 1; index > 0; index -= 1) {
    const swapIndex = randomInt(index + 1)
    ;[items[index], items[swapIndex]] = [items[swapIndex], items[index]]
  }
}
