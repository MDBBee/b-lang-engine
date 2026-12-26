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

export const SKILL_LEVEL_COLUMNS = {
  reading: ["readingLevel"],
  writing: ["writingLevel"],
  listening: ["listeningLevel"],
  speaking: ["speakingLevel"],
  spelling: ["spellingLevel"],
  "listening-speaking": ["listeningLevel", "speakingLevel"],
  comprehension: ["readingLevel", "listeningLevel"],
} as const satisfies Record<Subtest, readonly (keyof typeof progressSummary.$inferInsert)[]>

export async function updateSkillLevel(userId: string, subtest: Subtest): Promise<void> {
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

  const scored = answered.filter((question) => question.score !== null)
  if (scored.length === 0) return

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
