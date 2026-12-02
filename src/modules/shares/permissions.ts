/**
 * The rules of a private share, as pure functions.
 *
 * Kept apart from the service because they are the whole security model of the feature
 * and are worth testing without a database: who may offer what, and who may answer.
 */

/** Which of the three content columns a share row carries. */
export type ShareKind = "lecture" | "test" | "taxi-set"

export type ShareContentColumns = {
  lectureId: string | null
  testSessionId: string | null
  taxiSetId: string | null
}

/** The kind is read back from which column is set, never stored twice. */
export function shareKind(row: ShareContentColumns): ShareKind {
  if (row.lectureId) return "lecture"
  if (row.testSessionId) return "test"
  return "taxi-set"
}

/** Turn a kind into the one column to write, leaving the other two null. */
export function contentColumns(kind: ShareKind, contentId: string): ShareContentColumns {
  return {
    lectureId: kind === "lecture" ? contentId : null,
    testSessionId: kind === "test" ? contentId : null,
    taxiSetId: kind === "taxi-set" ? contentId : null,
  }
}

export type ShareRefusal = "NOT_OWNER" | "SELF_SHARE" | "ALREADY_PUBLIC" | "NOT_ORIGINAL"

export type ShareableContent = { userId: string; isDefault?: boolean; copiedFrom?: string | null }

/**
 * Why this content cannot be shared at all, whoever the recipient is.
 *
 * Split out from `refuseShare` so that the picker's list and the refusal cannot disagree:
 * the list of what you may share is literally "everything this returns null for". A rule
 * added here therefore reaches both at once.
 *
 * Ownership is checked first so that nothing is revealed about content the caller does not
 * own — the same reason the rest of the codebase answers 404 rather than 403. `copiedFrom`
 * is what blocks passing on something received: a test shared with you is yours to answer,
 * not yours to hand onward.
 */
export function notShareable(content: ShareableContent, sharerId: string): ShareRefusal | null {
  if (content.userId !== sharerId) return "NOT_OWNER"
  if (content.isDefault) return "ALREADY_PUBLIC"
  if (content.copiedFrom) return "NOT_ORIGINAL"
  return null
}

/** Why this person may not share this content with that person, or null when they may. */
export function refuseShare(
  content: ShareableContent,
  sharerId: string,
  recipientId: string,
): ShareRefusal | null {
  if (content.userId !== sharerId) return "NOT_OWNER"
  if (recipientId === sharerId) return "SELF_SHARE"
  return notShareable(content, sharerId)
}

export type ShareStatus = "pending" | "accepted" | "declined" | "revoked"

export type RespondRefusal = "NOT_RECIPIENT" | "ALREADY_ANSWERED"

/**
 * Only the recipient answers, and only once.
 *
 * "revoked" is not answerable either: the sharer has taken it back, so accepting would
 * hand access to somebody who is no longer offering it. Re-sharing reopens the row as
 * pending, which is how it becomes answerable again.
 */
export function refuseRespond(
  share: { toUserId: string; status: string },
  userId: string,
): RespondRefusal | null {
  if (share.toUserId !== userId) return "NOT_RECIPIENT"
  if (share.status !== "pending") return "ALREADY_ANSWERED"
  return null
}

/**
 * How many notifications each side has to read.
 *
 * The recipient's are the offers still waiting on them; the sharer's are the answers they
 * have not looked at yet. Both are derived from the rows themselves, which is why there is
 * no notifications table to keep in step.
 *
 * A revoke never counts for the sharer, because they are the one who did it — the service
 * stamps `sharerSeenAt` as it revokes, so their own action cannot arrive as unread news.
 */
export function unreadCounts(
  rows: Array<{ toUserId: string; status: string; sharerSeenAt: Date | null }>,
  userId: string,
) {
  let incoming = 0
  let outgoing = 0
  for (const row of rows) {
    if (row.toUserId === userId) {
      if (row.status === "pending") incoming += 1
    } else if (row.status !== "pending" && !row.sharerSeenAt) {
      outgoing += 1
    }
  }
  return { incoming, outgoing, total: incoming + outgoing }
}

/**
 * A name nobody else of this user's owns, for a copied test.
 *
 * `test_sessions_user_id_name_key` is unique on (userId, name), so handing someone a test
 * named like one they already have would fail the insert outright rather than arrive.
 */
export function uniqueCopyName(name: string, taken: Set<string>): string {
  if (!taken.has(name)) return name
  for (let n = 2; ; n += 1) {
    const candidate = `${name} (${n})`
    if (!taken.has(candidate)) return candidate
  }
}
