import { eq, and, or, isNull, sql } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { progressSummary, testQuestions, testSessions } from "../../core/database/schema.js"
import type { Subtest } from "../tests/validation.js"

export class ProgressError extends Error {
  constructor(
    message: string,
    public code: string,
  ) {
    super(message)
    this.name = "ProgressError"
  }
}

function getTodayString(): string {
  const now = new Date()
  return now.toISOString().split("T")[0]
}

function getYesterdayString(): string {
  const yesterday = new Date()
  yesterday.setDate(yesterday.getDate() - 1)
  return yesterday.toISOString().split("T")[0]
}

export async function getProgress(userId: string) {
  const [progress] = await db
    .select()
    .from(progressSummary)
    .where(eq(progressSummary.userId, userId))
    .limit(1)

  if (!progress) {
    return null
  }

  return progress
}

export async function addXP(userId: string, amount: number): Promise<void> {
  await db
    .insert(progressSummary)
    .values({ userId, xp: amount })
    .onConflictDoUpdate({
      target: progressSummary.userId,
      set: { xp: sql`${progressSummary.xp} + ${amount}` },
    })
}

export async function recordActivity(userId: string): Promise<void> {
  const today = getTodayString()
  const yesterday = getYesterdayString()

  const [existing] = await db
    .select()
    .from(progressSummary)
    .where(eq(progressSummary.userId, userId))
    .limit(1)

  if (existing && existing.lastActiveDate === today) {
    return
  }

  const newStreak = existing ? (existing.lastActiveDate === yesterday ? existing.streak + 1 : 1) : 1

  await db
    .insert(progressSummary)
    .values({ userId, streak: newStreak, lastActiveDate: today })
    .onConflictDoUpdate({
      target: progressSummary.userId,
      set: { streak: newStreak, lastActiveDate: today },
    })
}

/**
 * Which level columns a skill moves.
 *
 * Spelled out rather than built as `${subtest}Level`, which was a cast
 * (`as keyof typeof progressSummary`) over a string the type system could not check.
 * "listening-speaking" has no column of its own, and the dynamic version produced
 * `listening-speakingLevel`: Drizzle keeps an unknown key but `buildUpdateSet` walks the
 * **table's** columns, so the SET clause came out empty and Postgres rejected the
 * statement — a student could take the test and never finish it.
 *
 * It credits listening *and* speaking, because that is what the skill exercises. A
 * question carries one skill, so each half is judged on the same answer; that is the
 * point of the skill rather than a flaw in the measurement.
 */
export const SKILL_LEVEL_COLUMNS = {
  reading: ["readingLevel"],
  writing: ["writingLevel"],
  listening: ["listeningLevel"],
  speaking: ["speakingLevel"],
  spelling: ["spellingLevel"],
  "listening-speaking": ["listeningLevel", "speakingLevel"],
  // Credits the two ways the text can be taken in, because the student chooses: the
  // paragraphs are on the page to read and have a player each. Nothing records which was
  // used, so crediting one of them would be a guess — and the skill is named for the
  // comprehension, not for how the answer was typed.
  comprehension: ["readingLevel", "listeningLevel"],
} as const satisfies Record<Subtest, readonly (keyof typeof progressSummary.$inferInsert)[]>

export async function updateSkillLevel(userId: string, subtest: Subtest): Promise<void> {
  // Every question of this skill the student has completed. Read per question rather
  // than per session so an "all" test, whose session subtest is "all", still counts
  // towards each of the five skills it covered.
  const answered = await db
    .select({ score: testQuestions.score })
    .from(testQuestions)
    .innerJoin(testSessions, eq(testQuestions.sessionId, testSessions.id))
    .where(
      and(
        eq(testSessions.userId, userId),
        eq(testSessions.status, "completed"),
        or(
          eq(testQuestions.subtest, subtest),
          and(isNull(testQuestions.subtest), eq(testSessions.subtest, subtest)),
        ),
      ),
    )

  // Every question of a completed test now carries a mark: the auto-scored kinds from
  // comparing against the correct answer, the open-ended ones from the examiner's review.
  // They were excluded here while open_ended always scored 0 and would have held writing
  // and speaking at level 1 for good.
  const scored = answered.filter((question) => question.score !== null)
  if (scored.length === 0) return

  // A percentage. `testSessions.score` is a count of correct answers, so comparing it
  // to these thresholds directly — as this did — left every level stuck at 1.
  const percent = (scored.filter((question) => question.score === 1).length / scored.length) * 100

  let newLevel: number
  if (percent >= 90) {
    newLevel = 5
  } else if (percent >= 80) {
    newLevel = 4
  } else if (percent >= 60) {
    newLevel = 3
  } else if (percent >= 40) {
    newLevel = 2
  } else {
    newLevel = 1
  }

  await db
    .update(progressSummary)
    .set(Object.fromEntries(SKILL_LEVEL_COLUMNS[subtest].map((column) => [column, newLevel])))
    .where(eq(progressSummary.userId, userId))
}
