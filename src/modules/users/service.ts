/**
 * Admin management of the `user` table: list, change role, delete, and the per-user
 * activity summary shown in the admin UI. All functions assume the caller has already
 * passed requireAuth + requireAdmin — route-level trust boundary, not re-checked here.
 *
 * Deletion wipes rows this user owns in every user-scoped table. Some tables use a
 * cascading FK (session, account, deviceCode, taxiExamSets, taxiExamAttempts,
 * vocabularyCollections, and contentShares from both ends, so a deleted account takes its
 * private shares with it); the rest hold a plain `userId` without an FK, so each must be
 * deleted explicitly before the `user` row goes. One transaction so a partial delete can
 * never leave orphan data behind.
 */
import { and, count, eq, ilike, inArray, isNotNull, ne, or, sql } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import {
  appSettings,
  lectures,
  progressSummary,
  session,
  taxiExamAttempts,
  taxiExamQuestionBank,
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
  /** When the block was applied, or null when the account is not blocked. */
  blockedAt: string | null
  /** When it lifts; null while `blockedAt` is set means indefinitely. */
  blockedUntil: string | null
  /**
   * Whether the block is in force *now*, derived here so the view never repeats the
   * expiry comparison. An expired block reads as false and the row is left alone — it is
   * cleared the next time that account signs in.
   */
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

/**
 * Registered users and their activity counts, newest first.
 *
 * `search` matches name or email, case-insensitively, so an admin can ask for one person
 * by name instead of pulling the whole table — which matters when an agent reads this,
 * because the whole table would not fit in a tool result.
 */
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

/** Load one user or null — null is the admin UI's "unknown id" state. */
export async function findUser(id: string): Promise<UserRow | null> {
  const [row] = await db.select().from(user).where(eq(user.id, id)).limit(1)
  return row ? toUserRow(row) : null
}

/** Per-user activity variant used by the admin activity endpoint. */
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

/** Change a role. Can't change your own role, can't demote the last admin. */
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

/** How long each named duration runs for; `unlimited` has no end. */
const BLOCK_MS: Record<BlockUserInput["duration"], number | null> = {
  "1h": 60 * 60 * 1000,
  "1d": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
  "30d": 30 * 24 * 60 * 60 * 1000,
  unlimited: null,
}

/** Can't block yourself, and can't block the last admin — the same two guards as delete. */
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

/**
 * Block an account for a named duration, or indefinitely.
 *
 * **Their sessions are deleted in the same transaction, and that is the only thing that
 * takes effect at once.** Writing the columns alone would stop the next *sign-in* while
 * leaving anyone already signed in working normally — the view's `getServerSession` reads
 * Better Auth's session endpoint directly, so its shell would keep rendering. Nothing of
 * the person's own work is touched: the rows deleted are login sessions, which they
 * create again by signing in once the block lifts. Bearer tokens are session rows too, so
 * an agent login goes with them.
 */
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

/** Lift a block. Clears both columns, so the account signs in as it did before. */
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

/**
 * Delete a user and every row keyed to them. Cannot delete yourself, and cannot delete
 * the last admin. All wipes run in one transaction so a failure leaves nothing partial.
 */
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

  // Read out every S3 key this delete is about to strand, *before* the rows that name it
  // go. The deletes below are single statements rather than calls to `purgeLecture`, which
  // is what made this the one delete path in the app that orphaned objects: a user's
  // uploads, their extracted page images and their listening recordings all stayed in the
  // bucket for ever, and with no `s3:ListBucket` nothing could afterwards find them.
  //
  // Shared content is deliberately absent from both: the transaction hands `isDefault`
  // lectures and tests to the admin doing the deletion, so their objects must survive.
  const strandedObjects = await userLectureObjectKeys(targetId)
  const strandedAudio = await db
    .select({ audioKey: testQuestions.audioKey })
    .from(testQuestions)
    .innerJoin(testSessions, eq(testQuestions.sessionId, testSessions.id))
    .where(and(eq(testSessions.userId, targetId), eq(testSessions.isDefault, false)))

  await db.transaction(async (tx) => {
    // Shared content and the question bank are platform material, not personal data:
    // they carry this user's id only as an authorship stamp. Hand that stamp to the
    // admin doing the deletion so the content survives and stays manageable, then purge
    // everything that really is personal.
    await tx
      .update(taxiExamQuestionBank)
      .set({ createdBy: actorId })
      .where(eq(taxiExamQuestionBank.createdBy, targetId))
    await tx
      .update(lectures)
      .set({ userId: actorId })
      .where(and(eq(lectures.userId, targetId), eq(lectures.isDefault, true)))
    await tx
      .update(testSessions)
      .set({ userId: actorId })
      .where(and(eq(testSessions.userId, targetId), eq(testSessions.isDefault, true)))

    // Tables without a cascading FK to user.id — each needs an explicit delete.
    await tx.delete(appSettings).where(eq(appSettings.userId, targetId))
    await tx.delete(progressSummary).where(eq(progressSummary.userId, targetId))
    await tx.delete(vocabulary).where(eq(vocabulary.userId, targetId))
    await tx.delete(testSessions).where(eq(testSessions.userId, targetId))
    await tx.delete(lectures).where(eq(lectures.userId, targetId))
    // CASCADE handles session, account, device_code, taxi_exam_*, vocabulary_collections.
    await tx.delete(user).where(eq(user.id, targetId))
  })

  // After the commit, for the same reason the S3 cleanup below waits: a rolled-back
  // transaction leaves the row in place, and dropping it from the cache would only cost a
  // re-read — but there is no reason to pay it.
  forgetSettingsRows()

  // Only now: a transaction that rolled back must leave the bucket exactly as it was, and
  // an object cannot be put back. A failure here is logged and does not fail the delete —
  // the account is already gone, and refusing would only make it look as though it were
  // not.
  for (const key of strandedObjects) await forgetFile(key, "lecture object")
  await forgetUnusedAudio(strandedAudio.map((row) => row.audioKey))
}
