import { and, eq, exists, notExists, or, sql, type SQLWrapper } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { contentShares, testSessions } from "../../core/database/schema.js"

const LIVE = eq(contentShares.status, "accepted")

export function lectureSharedWith(userId: string, lectureIdRef: SQLWrapper) {
  return exists(
    db
      .select({ one: sql`1` })
      .from(contentShares)
      .where(
        and(eq(contentShares.lectureId, lectureIdRef), eq(contentShares.toUserId, userId), LIVE),
      ),
  )
}

export async function hasAcceptedLectureShare(userId: string, lectureId: string) {
  const [row] = await db
    .select({ id: contentShares.id })
    .from(contentShares)
    .where(and(eq(contentShares.lectureId, lectureId), eq(contentShares.toUserId, userId), LIVE))
    .limit(1)
  return Boolean(row)
}

export function sharedWithUser(userId: string, column: SQLWrapper, idRef: SQLWrapper) {
  return exists(
    db
      .select({ one: sql`1` })
      .from(contentShares)
      .where(and(eq(column, idRef), eq(contentShares.toUserId, userId), LIVE)),
  )
}

export function sharedByUser(userId: string, column: SQLWrapper, idRef: SQLWrapper) {
  return exists(
    db
      .select({ one: sql`1` })
      .from(contentShares)
      .where(and(eq(column, idRef), eq(contentShares.fromUserId, userId), LIVE)),
  )
}

export function taxiSetSharedWith(userId: string, setIdRef: SQLWrapper) {
  return exists(
    db
      .select({ one: sql`1` })
      .from(contentShares)
      .where(and(eq(contentShares.taxiSetId, setIdRef), eq(contentShares.toUserId, userId), LIVE)),
  )
}

export async function testSessionRevoked(
  userId: string,
  session: { userId: string; templateId: string | null },
) {
  if (!session.templateId || session.userId !== userId) return false
  const [share] = await db
    .select({ status: contentShares.status })
    .from(contentShares)
    .where(
      and(eq(contentShares.testSessionId, session.templateId), eq(contentShares.toUserId, userId)),
    )
    .limit(1)
  return share ? share.status !== "accepted" : false
}

export function testSessionUsable(userId: string) {
  return notExists(
    db
      .select({ one: sql`1` })
      .from(contentShares)
      .where(
        and(
          eq(contentShares.testSessionId, testSessions.templateId),
          eq(contentShares.toUserId, userId),
          or(
            eq(contentShares.status, "pending"),
            eq(contentShares.status, "declined"),
            eq(contentShares.status, "revoked"),
          ),
        ),
      ),
  )
}
