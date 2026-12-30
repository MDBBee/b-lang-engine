import { and, or, eq, desc } from "drizzle-orm"
import { db } from "../../../core/database/index.js"
import { taxiExamAttempts, taxiExamSets } from "../../../core/database/schema.js"
import type { TaxiExamAnswer, TaxiExamQuestion } from "../questions.js"
import { TaxiExamError } from "../errors.js"
import { randomInt } from "node:crypto"
import { taxiSetSharedWith } from "../../shares/access.js"

export async function startTaxiExamAttempt(
  setId: string,
  userId: string,
  timeLimitMinutes: number,
) {
  const set = await getSetRow(setId, userId)
  if (set.status !== "ready")
    throw new TaxiExamError("Preview and accept this set before starting it.", 409, "SET_NOT_READY")

  let latest = await latestAttemptForSet(setId, userId)
  if (latest?.status === "in_progress" && latest.deadlineAt && latest.deadlineAt <= new Date()) {
    await finishAttempt(latest, set.questions as TaxiExamQuestion[])
    latest = await latestAttemptForSet(setId, userId)
  }
  if (latest?.status === "in_progress") return latest

  const startedAt = new Date()
  const deadlineAt =
    timeLimitMinutes > 0 ? new Date(startedAt.getTime() + timeLimitMinutes * 60_000) : null
  const [attempt] = await db
    .insert(taxiExamAttempts)
    .values({
      userId,
      setId,
      status: "in_progress",
      timeLimitMinutes,
      currentQuestionIndex: 0,
      answers: {},
      startedAt,
      deadlineAt,
    })
    .returning()
  return attempt
}

export async function updateTaxiExamAttempt(
  attemptId: string,
  userId: string,
  action:
    | {
        action: "answer"
        questionId: string
        optionId: TaxiExamQuestion["correctOption"]
        checked: boolean
        currentQuestionIndex: number
      }
    | { action: "skip"; questionId: string; skipped: boolean; currentQuestionIndex: number }
    | { action: "position"; currentQuestionIndex: number }
    | { action: "pause" }
    | { action: "resume" }
    | { action: "remove_timer" }
    | { action: "finish" },
) {
  const attempt = await getAttemptRow(attemptId, userId)
  const set = await getSetRow(attempt.setId, userId)
  const questions = set.questions as TaxiExamQuestion[]

  if (attempt.status === "completed") return attempt
  if (attempt.deadlineAt && attempt.deadlineAt <= new Date())
    return finishAttempt(attempt, questions)
  if (
    attempt.pausedAt &&
    action.action !== "resume" &&
    action.action !== "remove_timer" &&
    action.action !== "finish"
  ) {
    throw new TaxiExamError("Resume the timer before changing this test.", 409, "ATTEMPT_PAUSED")
  }

  if (action.action === "finish") {
    const answers = (attempt.answers ?? {}) as Record<string, TaxiExamAnswer>
    const incomplete = questions.some(
      (question) => !answers[question.id]?.optionId && !answers[question.id]?.skipped,
    )
    if (incomplete) {
      throw new TaxiExamError(
        "Answer or skip every question before finishing.",
        409,
        "ATTEMPT_INCOMPLETE",
      )
    }
    return finishAttempt(attempt, questions)
  }

  if (action.action === "remove_timer") {
    const [updated] = await db
      .update(taxiExamAttempts)
      .set({
        timeLimitMinutes: 0,
        deadlineAt: null,
        pausedAt: null,
        remainingSeconds: null,
        updatedAt: new Date(),
      })
      .where(eq(taxiExamAttempts.id, attempt.id))
      .returning()
    return updated
  }

  if (action.action === "pause") {
    if (attempt.timeLimitMinutes === 0)
      throw new TaxiExamError("Untimed practice does not need pausing.", 409, "NO_TIMER")
    if (attempt.pausedAt) return attempt
    const remainingSeconds = attempt.deadlineAt
      ? Math.max(0, Math.ceil((attempt.deadlineAt.getTime() - Date.now()) / 1000))
      : (attempt.remainingSeconds ?? 0)
    if (remainingSeconds === 0) return finishAttempt(attempt, questions)
    const [paused] = await db
      .update(taxiExamAttempts)
      .set({
        pausedAt: new Date(),
        deadlineAt: null,
        remainingSeconds,
        updatedAt: new Date(),
      })
      .where(eq(taxiExamAttempts.id, attempt.id))
      .returning()
    return paused
  }

  if (action.action === "resume") {
    if (!attempt.pausedAt) return attempt
    const now = new Date()
    const [resumed] = await db
      .update(taxiExamAttempts)
      .set({
        pausedAt: null,
        deadlineAt: new Date(now.getTime() + (attempt.remainingSeconds ?? 0) * 1000),
        remainingSeconds: null,
        updatedAt: now,
      })
      .where(eq(taxiExamAttempts.id, attempt.id))
      .returning()
    return resumed
  }

  if (action.action === "position") {
    if (action.currentQuestionIndex >= questions.length) {
      throw new TaxiExamError("Question index is outside this test.", 400, "QUESTION_INDEX_INVALID")
    }
    const [updated] = await db
      .update(taxiExamAttempts)
      .set({
        currentQuestionIndex: action.currentQuestionIndex,
        updatedAt: new Date(),
      })
      .where(eq(taxiExamAttempts.id, attempt.id))
      .returning()
    return updated
  }

  if (action.action === "skip") {
    const questionExists = questions.some((question) => question.id === action.questionId)
    if (!questionExists)
      throw new TaxiExamError("Question does not belong to this test.", 400, "QUESTION_NOT_IN_SET")
    if (action.currentQuestionIndex >= questions.length) {
      throw new TaxiExamError("Question index is outside this test.", 400, "QUESTION_INDEX_INVALID")
    }

    const answers = { ...((attempt.answers as Record<string, TaxiExamAnswer>) ?? {}) }
    if (action.skipped) {
      answers[action.questionId] = { checked: false, skipped: true }
    } else {
      delete answers[action.questionId]
    }

    const [updated] = await db
      .update(taxiExamAttempts)
      .set({
        answers,
        currentQuestionIndex: action.currentQuestionIndex,
        updatedAt: new Date(),
      })
      .where(eq(taxiExamAttempts.id, attempt.id))
      .returning()
    return updated
  }

  const questionExists = questions.some((question) => question.id === action.questionId)
  if (!questionExists)
    throw new TaxiExamError("Question does not belong to this test.", 400, "QUESTION_NOT_IN_SET")
  if (action.currentQuestionIndex >= questions.length) {
    throw new TaxiExamError("Question index is outside this test.", 400, "QUESTION_INDEX_INVALID")
  }
  const answers = { ...((attempt.answers as Record<string, TaxiExamAnswer>) ?? {}) }
  answers[action.questionId] = { optionId: action.optionId, checked: action.checked }
  const [updated] = await db
    .update(taxiExamAttempts)
    .set({
      answers,
      currentQuestionIndex: action.currentQuestionIndex,
      updatedAt: new Date(),
    })
    .where(eq(taxiExamAttempts.id, attempt.id))
    .returning()
  return updated
}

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
