import { eq, and, sql } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { progressSummary, testSessions } from "../../core/database/schema.js"
import type { Subtest } from "../tests/validation.js"

export class ProgressError extends Error {
  constructor(
    message: string,
    public code: string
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
  const [existing] = await db
    .select()
    .from(progressSummary)
    .where(eq(progressSummary.userId, userId))
    .limit(1)

  if (!existing) {
    await db.insert(progressSummary).values({
      userId,
      xp: amount,
      streak: 0,
      readingLevel: 1,
      writingLevel: 1,
      listeningLevel: 1,
      speakingLevel: 1,
      spellingLevel: 1,
    })
    return
  }

  await db
    .update(progressSummary)
    .set({ xp: sql`${progressSummary.xp} + ${amount}` })
    .where(eq(progressSummary.userId, userId))
}

export async function recordActivity(userId: string): Promise<void> {
  const today = getTodayString()
  const yesterday = getYesterdayString()

  const [existing] = await db
    .select()
    .from(progressSummary)
    .where(eq(progressSummary.userId, userId))
    .limit(1)

  if (!existing) {
    await db.insert(progressSummary).values({
      userId,
      xp: 0,
      streak: 1,
      lastActiveDate: today,
      readingLevel: 1,
      writingLevel: 1,
      listeningLevel: 1,
      speakingLevel: 1,
      spellingLevel: 1,
    })
    return
  }

  if (existing.lastActiveDate === today) {
    return
  }

  let newStreak: number

  if (existing.lastActiveDate === yesterday) {
    newStreak = existing.streak + 1
  } else {
    newStreak = 1
  }

  await db
    .update(progressSummary)
    .set({ streak: newStreak, lastActiveDate: today })
    .where(eq(progressSummary.userId, userId))
}

export async function updateSkillLevel(userId: string, subtest: Subtest): Promise<void> {
  const tests = await db
    .select({ score: testSessions.score })
    .from(testSessions)
    .where(
      and(
        eq(testSessions.userId, userId),
        eq(testSessions.subtest, subtest),
        eq(testSessions.status, "completed")
      )
    )

  if (tests.length === 0) return

  const totalScore = tests.reduce((sum, t) => sum + (t.score || 0), 0)
  const avgScore = totalScore / tests.length

  let newLevel: number
  if (avgScore >= 90) {
    newLevel = 5
  } else if (avgScore >= 80) {
    newLevel = 4
  } else if (avgScore >= 60) {
    newLevel = 3
  } else if (avgScore >= 40) {
    newLevel = 2
  } else {
    newLevel = 1
  }

  const levelColumn = `${subtest}Level` as keyof typeof progressSummary

  await db
    .update(progressSummary)
    .set({ [levelColumn]: newLevel })
    .where(eq(progressSummary.userId, userId))
}
