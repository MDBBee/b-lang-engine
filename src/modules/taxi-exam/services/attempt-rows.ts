import { randomInt } from "node:crypto"
import { and, or, desc, eq } from "drizzle-orm"
import { db } from "../../../core/database/index.js"
import { taxiExamAttempts, taxiExamSets } from "../../../core/database/schema.js"
import { taxiSetSharedWith } from "../../shares/access.js"
import type { TaxiExamAnswer, TaxiExamQuestion } from "../questions.js"
import { TaxiExamError } from "../errors.js"

/**
 * One set this user may use: their own, or one shared with them and not yet revoked.
 *
 * The single chokepoint for a set — every read and every attempt goes through it, so
 * widening it here is what makes a shared exam answerable, and what makes a revoked one
 * stop answering. Attempts are already per-user rows keyed on (setId, userId), so the set
 * itself is never duplicated: the recipient writes their own attempt against the original.
 */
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
  // Scored on the answer itself, not on whether the student revealed it mid-test.
  // `checked` only records that "Check answer" was pressed, so requiring it here scored
  // a whole test as zero whenever the student simply answered and finished — which is
  // the normal way through. A skipped question has no option and counts as incorrect.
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
