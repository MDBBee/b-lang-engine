import { and, count, eq, ilike, inArray, isNotNull, ne, or, sql } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import {
  appSettings,
  lectures,
  progressSummary,
  session,
  taxiExamAttempts,
  taxiExamQuestionBank,
  ykiTasks,
  taxiExamSets,
  testQuestions,
  testSessions,
  user,
  vocabulary,
} from "../../core/database/schema.js"
import { isBlocked } from "../../core/auth/blocks.js"
import { forgetFile } from "../../core/storage/s3.js"
import { forgetSettingsRows } from "../../core/settings-cache.js"
import { userLectureObjectKeys } from "../lectures/service.js"
import { forgetUnusedAudio } from "../tests/audio-cleanup.js"
import type { BlockUserInput, UpdateUserInput } from "./validation.js"
import type { UserRole } from "../../core/auth/roles.js"

export class UserAdminError extends Error {
  constructor(
    message: string,
    public code: string,
    public status: number = 400,
  ) {
    super(message)
    this.name = "UserAdminError"
  }
}

export type UserRow = {
  id: string
  name: string
  email: string
  role: UserRole | string
  emailVerified: boolean
  image: string | null
  blockedAt: string | null
  blockedUntil: string | null
  blocked: boolean
  createdAt: string
  updatedAt: string
}

export type UserActivity = {
  lectures: number
  testSessions: { total: number; completed: number }
  vocabulary: number
  taxiExamSets: { total: number; completed: number }
  taxiExamAttempts: { total: number; completed: number }
}

export type UserListRow = UserRow & { activity: UserActivity }

function toUserRow(row: typeof user.$inferSelect): UserRow {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    emailVerified: row.emailVerified,
    image: row.image ?? null,
    blockedAt: row.blockedAt?.toISOString() ?? null,
    blockedUntil: row.blockedUntil?.toISOString() ?? null,
    blocked: isBlocked(row),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

export async function listUsers(search?: string): Promise<UserListRow[]> {
  const term = search?.trim()
  const rows = await db
    .select()
    .from(user)
    .where(term ? or(ilike(user.name, `%${term}%`), ilike(user.email, `%${term}%`)) : undefined)
    .orderBy(sql`${user.createdAt} desc`)
  if (rows.length === 0) return []

  const userIds = rows.map((row) => row.id)
  const [
    lectureCounts,
    testCounts,
    completedTestCounts,
    vocabularyCounts,
    taxiSetCounts,
    completedTaxiSetCounts,
    taxiAttemptCounts,
    completedTaxiAttemptCounts,
  ] = await Promise.all([
    db
      .select({ userId: lectures.userId, c: count() })
      .from(lectures)
      .where(inArray(lectures.userId, userIds))
      .groupBy(lectures.userId),
    db
      .select({ userId: testSessions.userId, c: count() })
      .from(testSessions)
      .where(inArray(testSessions.userId, userIds))
      .groupBy(testSessions.userId),
    db
      .select({ userId: testSessions.userId, c: count() })
      .from(testSessions)
      .where(and(inArray(testSessions.userId, userIds), isNotNull(testSessions.completedAt)))
      .groupBy(testSessions.userId),
    db
      .select({ userId: vocabulary.userId, c: count() })
      .from(vocabulary)
      .where(inArray(vocabulary.userId, userIds))
      .groupBy(vocabulary.userId),
    db
      .select({ userId: taxiExamSets.userId, c: count() })
      .from(taxiExamSets)
      .where(inArray(taxiExamSets.userId, userIds))
      .groupBy(taxiExamSets.userId),
    db
      .select({ userId: taxiExamSets.userId, c: count() })
      .from(taxiExamSets)
      .where(and(inArray(taxiExamSets.userId, userIds), eq(taxiExamSets.status, "completed")))
      .groupBy(taxiExamSets.userId),
    db
      .select({ userId: taxiExamAttempts.userId, c: count() })
      .from(taxiExamAttempts)
      .where(inArray(taxiExamAttempts.userId, userIds))
      .groupBy(taxiExamAttempts.userId),
    db
      .select({ userId: taxiExamAttempts.userId, c: count() })
      .from(taxiExamAttempts)
      .where(
        and(inArray(taxiExamAttempts.userId, userIds), eq(taxiExamAttempts.status, "completed")),
      )
      .groupBy(taxiExamAttempts.userId),
  ])

  const activityByUser = new Map<string, UserActivity>()
  for (const id of userIds) {
    activityByUser.set(id, {
      lectures: 0,
      testSessions: { total: 0, completed: 0 },
      vocabulary: 0,
      taxiExamSets: { total: 0, completed: 0 },
      taxiExamAttempts: { total: 0, completed: 0 },
    })
  }

  for (const row of lectureCounts) activityByUser.get(row.userId)!.lectures = Number(row.c)
  for (const row of testCounts) activityByUser.get(row.userId)!.testSessions.total = Number(row.c)
  for (const row of completedTestCounts)
    activityByUser.get(row.userId)!.testSessions.completed = Number(row.c)
  for (const row of vocabularyCounts) activityByUser.get(row.userId)!.vocabulary = Number(row.c)
  for (const row of taxiSetCounts)
    activityByUser.get(row.userId)!.taxiExamSets.total = Number(row.c)
  for (const row of completedTaxiSetCounts)
    activityByUser.get(row.userId)!.taxiExamSets.completed = Number(row.c)
  for (const row of taxiAttemptCounts)
    activityByUser.get(row.userId)!.taxiExamAttempts.total = Number(row.c)
  for (const row of completedTaxiAttemptCounts)
    activityByUser.get(row.userId)!.taxiExamAttempts.completed = Number(row.c)

  return rows.map((row) => ({
    ...toUserRow(row),
    activity: activityByUser.get(row.id)!,
  }))
}

export async function findUser(id: string): Promise<UserRow | null> {
  const [row] = await db.select().from(user).where(eq(user.id, id)).limit(1)
  return row ? toUserRow(row) : null
}

export async function getUserActivity(userId: string): Promise<UserActivity> {
  const [[lec], [ts], [tsDone], [voc], [tes], [tesDone], [tea], [teaDone]] = await Promise.all([
    db.select({ c: count() }).from(lectures).where(eq(lectures.userId, userId)),
    db.select({ c: count() }).from(testSessions).where(eq(testSessions.userId, userId)),
    db
      .select({ c: count() })
      .from(testSessions)
      .where(and(eq(testSessions.userId, userId), isNotNull(testSessions.completedAt))),
    db.select({ c: count() }).from(vocabulary).where(eq(vocabulary.userId, userId)),
    db.select({ c: count() }).from(taxiExamSets).where(eq(taxiExamSets.userId, userId)),
    db
      .select({ c: count() })
      .from(taxiExamSets)
      .where(and(eq(taxiExamSets.userId, userId), eq(taxiExamSets.status, "completed"))),
    db.select({ c: count() }).from(taxiExamAttempts).where(eq(taxiExamAttempts.userId, userId)),
    db
      .select({ c: count() })
      .from(taxiExamAttempts)
      .where(and(eq(taxiExamAttempts.userId, userId), eq(taxiExamAttempts.status, "completed"))),
  ])

  return {
    lectures: Number(lec.c),
    testSessions: { total: Number(ts.c), completed: Number(tsDone.c) },
    vocabulary: Number(voc.c),
    taxiExamSets: { total: Number(tes.c), completed: Number(tesDone.c) },
    taxiExamAttempts: { total: Number(tea.c), completed: Number(teaDone.c) },
  }
}

export async function updateUser(
  actorId: string,
  targetId: string,
  input: UpdateUserInput,
): Promise<UserRow> {
  const target = await findUser(targetId)
  if (!target) throw new UserAdminError("User not found.", "NOT_FOUND", 404)

  if (input.role !== undefined && input.role !== target.role) {
    if (actorId === targetId) {
      throw new UserAdminError("You cannot change your own role.", "SELF_ROLE_CHANGE", 400)
    }
    if (target.role === "admin" && input.role !== "admin") {
      const [{ c }] = await db
        .select({ c: count() })
        .from(user)
        .where(and(eq(user.role, "admin"), ne(user.id, targetId)))
      if (Number(c) === 0) {
        throw new UserAdminError(
          "This is the last admin. Promote another user first.",
          "LAST_ADMIN",
          400,
        )
      }
    }
  }

  const [updated] = await db
    .update(user)
    .set({ ...(input.role !== undefined ? { role: input.role } : {}) })
    .where(eq(user.id, targetId))
    .returning()
  return toUserRow(updated)
}

const BLOCK_MS: Record<BlockUserInput["duration"], number | null> = {
  "1h": 60 * 60 * 1000,
  "1d": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
  "30d": 30 * 24 * 60 * 60 * 1000,
  unlimited: null,
}

async function assertBlockable(actorId: string, targetId: string): Promise<UserRow> {
  if (actorId === targetId) {
    throw new UserAdminError("You cannot block your own account.", "SELF_BLOCK", 400)
  }
  const target = await findUser(targetId)
  if (!target) throw new UserAdminError("User not found.", "NOT_FOUND", 404)

  if (target.role === "admin") {
    const [{ c }] = await db
      .select({ c: count() })
      .from(user)
      .where(and(eq(user.role, "admin"), ne(user.id, targetId)))
    if (Number(c) === 0) {
      throw new UserAdminError(
        "This is the last admin. Promote another user first.",
        "LAST_ADMIN",
        400,
      )
    }
  }
  return target
}

export async function blockUser(
  actorId: string,
  targetId: string,
  input: BlockUserInput,
): Promise<UserRow> {
  await assertBlockable(actorId, targetId)

  const span = BLOCK_MS[input.duration]
  const now = new Date()
  const until = span === null ? null : new Date(now.getTime() + span)

  const [updated] = await db.transaction(async (tx) => {
    await tx.delete(session).where(eq(session.userId, targetId))
    return await tx
      .update(user)
      .set({ blockedAt: now, blockedUntil: until })
      .where(eq(user.id, targetId))
      .returning()
  })
  return toUserRow(updated)
}

export async function unblockUser(targetId: string): Promise<UserRow> {
  const target = await findUser(targetId)
  if (!target) throw new UserAdminError("User not found.", "NOT_FOUND", 404)

  const [updated] = await db
    .update(user)
    .set({ blockedAt: null, blockedUntil: null })
    .where(eq(user.id, targetId))
    .returning()
  return toUserRow(updated)
}

export async function deleteUser(actorId: string, targetId: string): Promise<void> {
  if (actorId === targetId) {
    throw new UserAdminError("You cannot delete your own account from here.", "SELF_DELETE", 400)
  }
  const target = await findUser(targetId)
  if (!target) throw new UserAdminError("User not found.", "NOT_FOUND", 404)

  if (target.role === "admin") {
    const [{ c }] = await db
      .select({ c: count() })
      .from(user)
      .where(and(eq(user.role, "admin"), ne(user.id, targetId)))
    if (Number(c) === 0) {
      throw new UserAdminError(
        "This is the last admin. Promote another user first.",
        "LAST_ADMIN",
        400,
      )
    }
  }

  const strandedObjects = await userLectureObjectKeys(targetId)
  const strandedAudio = await db
    .select({ audioKey: testQuestions.audioKey })
    .from(testQuestions)
    .innerJoin(testSessions, eq(testQuestions.sessionId, testSessions.id))
    .where(and(eq(testSessions.userId, targetId), eq(testSessions.isDefault, false)))

  await db.transaction(async (tx) => {
    await tx
      .update(taxiExamQuestionBank)
      .set({ createdBy: actorId })
      .where(eq(taxiExamQuestionBank.createdBy, targetId))
    await tx.update(ykiTasks).set({ createdBy: actorId }).where(eq(ykiTasks.createdBy, targetId))
    await tx
      .update(lectures)
      .set({ userId: actorId })
      .where(and(eq(lectures.userId, targetId), eq(lectures.isDefault, true)))
    await tx
      .update(testSessions)
      .set({ userId: actorId })
      .where(and(eq(testSessions.userId, targetId), eq(testSessions.isDefault, true)))

    await tx.delete(appSettings).where(eq(appSettings.userId, targetId))
    await tx.delete(progressSummary).where(eq(progressSummary.userId, targetId))
    await tx.delete(vocabulary).where(eq(vocabulary.userId, targetId))
    await tx.delete(testSessions).where(eq(testSessions.userId, targetId))
    await tx.delete(lectures).where(eq(lectures.userId, targetId))
    await tx.delete(user).where(eq(user.id, targetId))
  })

  forgetSettingsRows()

  for (const key of strandedObjects) await forgetFile(key, "lecture object")
  await forgetUnusedAudio(strandedAudio.map((row) => row.audioKey))
}
