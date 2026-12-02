/**
 * What a live share lets its recipient reach — and what revoking it takes away again.
 *
 * A leaf on purpose: it imports the database and the schema and nothing else, so every
 * feature module whose read and write paths widen (`lectures`, `tests`, `taxi-exam`,
 * `chatbot`, `history`) can use it without importing the share service, which imports
 * them back.
 *
 * **A share is a permission, not a handover.** Only `status = "accepted"` grants anything,
 * so a pending, declined or revoked row grants nothing and the sharer can take access
 * back at any time. Nothing is deleted when they do: a revoked row stays, which is what
 * lets a re-share hand back the very same work.
 */
import { and, eq, exists, notExists, or, sql, type SQLWrapper } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { contentShares, testSessions } from "../../core/database/schema.js"

/** The one condition that grants anything. */
const LIVE = eq(contentShares.status, "accepted")

/**
 * An `exists` subquery for a lecture-listing query: this lecture is shared with this user.
 *
 * Takes the lecture id as a column reference so it can sit in a where clause beside
 * `eq(lectures.userId, userId)` — a subquery, never a join, for the same reason
 * `getUserLectures` uses `exists` for its other flags: a join would duplicate cards.
 */
export function lectureSharedWith(userId: string, lectureIdRef: SQLWrapper) {
  return exists(
    db
      .select({ one: sql`1` })
      .from(contentShares)
      .where(and(eq(contentShares.lectureId, lectureIdRef), eq(contentShares.toUserId, userId), LIVE)),
  )
}

/** Whether one named lecture is readable by this user through a live share. */
export async function hasAcceptedLectureShare(userId: string, lectureId: string) {
  const [row] = await db
    .select({ id: contentShares.id })
    .from(contentShares)
    .where(and(eq(contentShares.lectureId, lectureId), eq(contentShares.toUserId, userId), LIVE))
    .limit(1)
  return Boolean(row)
}

/**
 * "Somebody granted me this" and "I granted somebody this", as list-query flags.
 *
 * Both follow the same LIVE rule as the access helpers above: an accepted share only. A
 * pending offer grants nothing and is not a fact about the content yet, and a revoked one
 * grants nothing any more — the Shared content dialog is where offers in flight are seen.
 *
 * `column` is the content column to match (`contentShares.lectureId` and friends) and
 * `idRef` is the id to match it against, which for a shared test is the session's
 * `templateId` rather than its own id.
 */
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

/** The same for a taxi-exam set, which the recipient reads and attempts in place. */
export function taxiSetSharedWith(userId: string, setIdRef: SQLWrapper) {
  return exists(
    db
      .select({ one: sql`1` })
      .from(contentShares)
      .where(and(eq(contentShares.taxiSetId, setIdRef), eq(contentShares.toUserId, userId), LIVE)),
  )
}

export async function hasAcceptedTaxiSetShare(userId: string, setId: string) {
  const [row] = await db
    .select({ id: contentShares.id })
    .from(contentShares)
    .where(and(eq(contentShares.taxiSetId, setId), eq(contentShares.toUserId, userId), LIVE))
    .limit(1)
  return Boolean(row)
}

/**
 * Whether this session is one the recipient may no longer use.
 *
 * A shared test is answered in a session of the recipient's own, because the answers are
 * columns on that session's question rows and there is nowhere else to put them. So the
 * session is theirs, and revoking has to be expressed as *this* rule rather than as
 * ownership.
 *
 * **Keyed on the share row, never on the template's `isDefault` flag.** A copy of a public
 * template has no share row at all, and un-publishing that template must leave the copies
 * people already took alone — which is exactly what `setTestShared` promises. So: no row
 * means an ordinary copy, always usable; a row means usable only while it is accepted.
 */
export async function testSessionRevoked(
  userId: string,
  session: { userId: string; templateId: string | null },
) {
  if (!session.templateId || session.userId !== userId) return false
  const [share] = await db
    .select({ status: contentShares.status })
    .from(contentShares)
    .where(and(
      eq(contentShares.testSessionId, session.templateId),
      eq(contentShares.toUserId, userId),
    ))
    .limit(1)
  return share ? share.status !== "accepted" : false
}

/**
 * The list-query form of the rule above: hide the sessions whose share is not live.
 *
 * `notExists` rather than a join, and scoped to this user's own rows, so a public
 * template's copies — which have no share row — are untouched.
 */
export function testSessionUsable(userId: string) {
  return notExists(
    db
      .select({ one: sql`1` })
      .from(contentShares)
      .where(and(
        eq(contentShares.testSessionId, testSessions.templateId),
        eq(contentShares.toUserId, userId),
        or(
          eq(contentShares.status, "pending"),
          eq(contentShares.status, "declined"),
          eq(contentShares.status, "revoked"),
        ),
      )),
  )
}
