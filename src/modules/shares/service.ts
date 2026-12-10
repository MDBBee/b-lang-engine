/**
 * Private sharing: one user handing one lecture, test or taxi-exam set to one other.
 *
 * Two halves that are really one list. Offering content writes a `content_shares` row;
 * the recipient's notifications are the rows still pending on them, and the sharer's are
 * the rows they have answered. Nothing else records a notification, so an acknowledgement
 * cannot disagree with the share it belongs to.
 *
 * **A share is a permission, and the sharer can take it back.** Nothing is handed over: a
 * lecture is readable, a test and a taxi set are readable *and* answerable, and all three
 * stop the moment the sharer revokes. `shares/access.ts` holds what a live share reaches.
 *
 * The one place that needs a row of the recipient's own is a test, because a test's
 * answers are columns on its question rows and two people cannot answer the same ones.
 * So the recipient answers in a session of their own, and `testSessionRevoked` is what
 * makes that session stop working when the share does — ownership alone could not.
 *
 * **Revoking hides, it never deletes.** The row stays as `revoked`, holding the key to the
 * recipient's answers, so re-sharing hands back the same work rather than a blank copy.
 */
import { and, desc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm"
import { alias } from "drizzle-orm/pg-core"
import { db } from "../../core/database/index.js"
import {
  contentShares,
  lectures,
  taxiExamSets,
  testSessions,
  user,
} from "../../core/database/schema.js"
import { copyTestForUser } from "../tests/sharing.service.js"
import {
  contentColumns,
  notShareable,
  refuseRespond,
  refuseShare,
  shareKind,
  unreadCounts,
  type ShareKind,
  type ShareStatus,
} from "./permissions.js"

export class ShareError extends Error {
  constructor(
    message: string,
    public code: string,
    public status: number = 400,
  ) {
    super(message)
    this.name = "ShareError"
  }
}

const REFUSALS: Record<string, { message: string; code: string; status: number }> = {
  // 404, not 403: the same answer a stranger's id gets anywhere else in this codebase, so
  // asking cannot confirm that someone else's lecture exists.
  NOT_OWNER: { message: "Not found.", code: "NOT_FOUND", status: 404 },
  SELF_SHARE: { message: "That is your own account.", code: "SELF_SHARE", status: 400 },
  ALREADY_PUBLIC: {
    message: "This is already shared with everyone.",
    code: "ALREADY_PUBLIC",
    status: 409,
  },
  NOT_ORIGINAL: {
    message: "This was shared with you, so it is not yours to pass on.",
    code: "NOT_ORIGINAL",
    status: 409,
  },
  NOT_RECIPIENT: { message: "Not found.", code: "NOT_FOUND", status: 404 },
  ALREADY_ANSWERED: {
    message: "You have already answered this one.",
    code: "ALREADY_ANSWERED",
    status: 409,
  },
}

function refuse(reason: string): never {
  const detail = REFUSALS[reason] ?? { message: "Not found.", code: "NOT_FOUND", status: 404 }
  throw new ShareError(detail.message, detail.code, detail.status)
}

/** The sharer's own view of one piece of content: who owns it, what it is called. */
async function loadContent(kind: ShareKind, contentId: string) {
  if (kind === "lecture") {
    const [row] = await db
      .select({ userId: lectures.userId, name: lectures.name, isDefault: lectures.isDefault })
      .from(lectures)
      .where(eq(lectures.id, contentId))
      .limit(1)
    return row ? { ...row, copiedFrom: null as string | null, status: "ready" } : null
  }
  if (kind === "test") {
    const [row] = await db
      .select({
        userId: testSessions.userId,
        name: testSessions.name,
        isDefault: testSessions.isDefault,
        // A test copied from someone else's: not theirs to pass on.
        copiedFrom: testSessions.templateId,
      })
      .from(testSessions)
      .where(eq(testSessions.id, contentId))
      .limit(1)
    return row ? { ...row, status: "ready" } : null
  }
  const [row] = await db
    .select({
      userId: taxiExamSets.userId,
      name: taxiExamSets.title,
      status: taxiExamSets.status,
      copiedFrom: taxiExamSets.sourceSetId,
    })
    .from(taxiExamSets)
    .where(eq(taxiExamSets.id, contentId))
    .limit(1)
  return row ? { ...row, isDefault: false } : null
}

/**
 * Offer one piece of content to the person at this email address.
 *
 * The recipient is named by email because non-admins have no user directory — every route
 * in `users/` is admin-only, and sharing must not become one. The cost is that an unknown
 * address has to say so, which does reveal whether an account exists.
 */
export async function shareContent(
  sharerId: string,
  input: { kind: ShareKind; contentId: string; email: string; note?: string },
) {
  const content = await loadContent(input.kind, input.contentId)
  if (!content) refuse("NOT_OWNER")

  const [recipient] = await db
    .select({ id: user.id, name: user.name, email: user.email })
    .from(user)
    .where(eq(sql`lower(${user.email})`, input.email.trim().toLowerCase()))
    .limit(1)
  if (!recipient) {
    throw new ShareError("Nobody here uses that email address.", "RECIPIENT_NOT_FOUND", 404)
  }

  const reason = refuseShare(content, sharerId, recipient.id)
  if (reason) refuse(reason)

  if (input.kind === "taxi-set" && content.status !== "ready") {
    throw new ShareError("This exam set is not finished yet.", "SET_NOT_READY", 409)
  }

  const columns = contentColumns(input.kind, input.contentId)
  const note = input.note?.trim() || null

  // A share they already answered is re-opened rather than duplicated — the unique index
  // per (recipient, content) is what makes a second row impossible, and a declined offer
  // should be askable again.
  const [existing] = await db
    .select({ id: contentShares.id, status: contentShares.status })
    .from(contentShares)
    .where(
      and(
        eq(contentShares.toUserId, recipient.id),
        columns.lectureId
          ? eq(contentShares.lectureId, columns.lectureId)
          : columns.testSessionId
            ? eq(contentShares.testSessionId, columns.testSessionId)
            : eq(contentShares.taxiSetId, columns.taxiSetId!),
      ),
    )
    .limit(1)

  if (existing?.status === "pending") {
    throw new ShareError("They already have this waiting.", "ALREADY_SHARED", 409)
  }
  if (existing?.status === "accepted") {
    throw new ShareError("They already accepted this.", "ALREADY_SHARED", 409)
  }

  const values = {
    ...columns,
    fromUserId: sharerId,
    toUserId: recipient.id,
    note,
    status: "pending",
    copyId: null,
    respondedAt: null,
    sharerSeenAt: null,
  }

  const [share] = existing
    ? await db
        .update(contentShares)
        .set({ ...values, createdAt: new Date() })
        .where(eq(contentShares.id, existing.id))
        .returning()
    : await db.insert(contentShares).values(values).returning()

  return {
    id: share.id,
    kind: input.kind,
    title: content.name,
    recipient: { name: recipient.name, email: recipient.email },
  }
}

export type ShareNotification = {
  id: string
  kind: ShareKind
  direction: "incoming" | "outgoing"
  status: ShareStatus
  /** What was shared, by the name its owner gave it. */
  title: string
  note: string | null
  /** The other person: the sharer on an incoming offer, the recipient on an outgoing one. */
  person: { name: string | null; email: string | null }
  /** The content to open — the recipient's own copy once a test or set was accepted. */
  openId: string | null
  createdAt: string
  respondedAt: string | null
  /** Outgoing only: whether the sharer has read this answer. */
  seen: boolean
}

const fromUser = alias(user, "share_from_user")
const toUser = alias(user, "share_to_user")

/**
 * Everything in this person's notification list, both directions, newest first.
 *
 * One query with the content tables joined for their names: a share is worthless to read
 * without the name of what was shared, and three left joins are how one row says which of
 * the three it is.
 */
export async function listNotifications(userId: string) {
  const rows = await db
    .select({
      id: contentShares.id,
      lectureId: contentShares.lectureId,
      testSessionId: contentShares.testSessionId,
      taxiSetId: contentShares.taxiSetId,
      fromUserId: contentShares.fromUserId,
      toUserId: contentShares.toUserId,
      note: contentShares.note,
      status: contentShares.status,
      copyId: contentShares.copyId,
      createdAt: contentShares.createdAt,
      respondedAt: contentShares.respondedAt,
      sharerSeenAt: contentShares.sharerSeenAt,
      lectureName: lectures.name,
      testName: testSessions.name,
      taxiTitle: taxiExamSets.title,
      fromName: fromUser.name,
      fromEmail: fromUser.email,
      toName: toUser.name,
      toEmail: toUser.email,
    })
    .from(contentShares)
    .leftJoin(lectures, eq(lectures.id, contentShares.lectureId))
    .leftJoin(testSessions, eq(testSessions.id, contentShares.testSessionId))
    .leftJoin(taxiExamSets, eq(taxiExamSets.id, contentShares.taxiSetId))
    .leftJoin(fromUser, eq(fromUser.id, contentShares.fromUserId))
    .leftJoin(toUser, eq(toUser.id, contentShares.toUserId))
    .where(or(eq(contentShares.toUserId, userId), eq(contentShares.fromUserId, userId)))
    .orderBy(desc(contentShares.createdAt))

  const notifications: ShareNotification[] = rows.map((row) => {
    const kind = shareKind(row)
    const incoming = row.toUserId === userId
    const contentId = row.lectureId ?? row.testSessionId ?? row.taxiSetId
    return {
      id: row.id,
      kind,
      direction: incoming ? ("incoming" as const) : ("outgoing" as const),
      status: row.status as ShareStatus,
      title: row.lectureName ?? row.testName ?? row.taxiTitle ?? "Deleted content",
      note: row.note,
      person: incoming
        ? { name: row.fromName, email: row.fromEmail }
        : { name: row.toName, email: row.toEmail },
      // A lecture is opened where it lives; a copied test or set is opened as the copy.
      // Only a live, incoming share is openable, and only a test is opened as a row of
      // the recipient's own — the lecture and the set are opened where they live.
      openId:
        !incoming || row.status !== "accepted" ? null : kind === "test" ? row.copyId : contentId,
      createdAt: row.createdAt.toISOString(),
      respondedAt: row.respondedAt?.toISOString() ?? null,
      seen: Boolean(row.sharerSeenAt),
    }
  })

  return { notifications, unread: unreadCounts(rows, userId) }
}

/** Just the badge numbers, for a caller that only wants to know if there is anything. */
export async function countUnread(userId: string) {
  const rows = await db
    .select({
      toUserId: contentShares.toUserId,
      status: contentShares.status,
      sharerSeenAt: contentShares.sharerSeenAt,
    })
    .from(contentShares)
    .where(or(eq(contentShares.toUserId, userId), eq(contentShares.fromUserId, userId)))
  return unreadCounts(rows, userId)
}

/**
 * Accept or decline an offer, which is also what tells the sharer.
 *
 * Accepting a test or a set copies it here and now rather than when they first open it:
 * the sharer is told "accepted", and that has to mean the recipient holds it, not that
 * they might later.
 */
export async function respondToShare(userId: string, shareId: string, accept: boolean) {
  const [share] = await db
    .select()
    .from(contentShares)
    .where(eq(contentShares.id, shareId))
    .limit(1)
  if (!share) refuse("NOT_RECIPIENT")

  const reason = refuseRespond(share, userId)
  if (reason) refuse(reason)

  if (!accept) {
    const [declined] = await db
      .update(contentShares)
      .set({ status: "declined", respondedAt: new Date(), sharerSeenAt: null })
      .where(eq(contentShares.id, shareId))
      .returning()
    return { status: declined.status, openId: null, kind: shareKind(share) }
  }

  const kind = shareKind(share)
  // Only a test needs a row of its own, for the recipient's answers. A lecture and a taxi
  // set are read in place — a taxi attempt is already its own per-user row, so the set
  // itself never has to be duplicated.
  const copyId = kind === "test" ? (await copyTestForUser(share.testSessionId!, userId)).id : null

  const [accepted] = await db
    .update(contentShares)
    .set({ status: "accepted", respondedAt: new Date(), sharerSeenAt: null, copyId })
    .where(eq(contentShares.id, shareId))
    .returning()

  return {
    status: accepted.status,
    // Where the recipient goes: the lecture and the set are opened in place, and only a
    // test has a row of its own to open.
    openId: kind === "test" ? copyId : kind === "lecture" ? share.lectureId : share.taxiSetId,
    kind,
  }
}

/** Mark the answers this sharer has now read, so their notification count drops. */
export async function markAnswersSeen(userId: string, shareIds?: string[]) {
  const unseen = and(
    eq(contentShares.fromUserId, userId),
    ne(contentShares.status, "pending"),
    isNull(contentShares.sharerSeenAt),
  )
  await db
    .update(contentShares)
    .set({ sharerSeenAt: new Date() })
    .where(shareIds?.length ? and(unseen, inArray(contentShares.id, shareIds)) : unseen)
}

/**
 * Take a share back.
 *
 * Two different things behind one action, because the row means two different things:
 *
 * - **pending or answered**: there is nothing to revoke, so the row is simply deleted and
 *   the offer is gone.
 * - **accepted**: the recipient is using it, so the row is kept as `revoked`. That is what
 *   closes their access — `access.ts` grants on `accepted` alone — and the row is still
 *   the key to the test answers they have already written, so re-sharing restores them
 *   rather than handing back a blank copy.
 *
 * `sharerSeenAt` is stamped as it revokes: the sharer did this, so it must not come back
 * to them as unread news.
 */
export async function revokeShare(userId: string, shareId: string) {
  const [share] = await db
    .select({ id: contentShares.id, status: contentShares.status })
    .from(contentShares)
    .where(and(eq(contentShares.id, shareId), eq(contentShares.fromUserId, userId)))
    .limit(1)
  if (!share) return null

  if (share.status !== "accepted") {
    await db.delete(contentShares).where(eq(contentShares.id, shareId))
    return "withdrawn" as const
  }

  await db
    .update(contentShares)
    .set({ status: "revoked", respondedAt: new Date(), sharerSeenAt: new Date() })
    .where(eq(contentShares.id, shareId))
  return "revoked" as const
}

export type ShareableItem = {
  id: string
  name: string
  /** One short line under the name, so a list of ten is still readable. */
  meta: string
}

/**
 * Everything this user may share, for the picker in the Shared content dialog.
 *
 * The rules are not restated here: each list is "the rows `notShareable` returns null
 * for", so the picker cannot offer something `shareContent` would then refuse. Items
 * already shared with somebody stay in the list — one lecture can go to several people.
 */
export async function listShareable(userId: string) {
  const [ownLectures, ownTests, ownSets] = await Promise.all([
    db
      .select({
        id: lectures.id,
        name: lectures.name,
        userId: lectures.userId,
        isDefault: lectures.isDefault,
        source: lectures.source,
        difficulty: lectures.difficulty,
        createdAt: lectures.createdAt,
      })
      .from(lectures)
      .where(eq(lectures.userId, userId))
      .orderBy(desc(lectures.createdAt)),
    db
      .select({
        id: testSessions.id,
        name: testSessions.name,
        userId: testSessions.userId,
        isDefault: testSessions.isDefault,
        copiedFrom: testSessions.templateId,
        subtest: testSessions.subtest,
        skills: testSessions.skills,
        difficulty: testSessions.difficulty,
        startedAt: testSessions.startedAt,
      })
      .from(testSessions)
      .where(eq(testSessions.userId, userId))
      .orderBy(desc(testSessions.startedAt)),
    db
      .select({
        id: taxiExamSets.id,
        name: taxiExamSets.title,
        userId: taxiExamSets.userId,
        copiedFrom: taxiExamSets.sourceSetId,
        status: taxiExamSets.status,
        questionCount: taxiExamSets.questionCount,
        difficulty: taxiExamSets.difficulty,
        createdAt: taxiExamSets.createdAt,
      })
      .from(taxiExamSets)
      .where(eq(taxiExamSets.userId, userId))
      .orderBy(desc(taxiExamSets.createdAt)),
  ])

  const day = (at: Date) => at.toISOString().slice(0, 10)

  return {
    lectures: ownLectures
      .filter((row) => !notShareable(row, userId))
      .map((row): ShareableItem => ({
        id: row.id,
        name: row.name,
        meta: `${row.source === "scenario" ? "Scenario" : "Upload"} · ${row.difficulty} · ${day(row.createdAt)}`,
      })),
    tests: ownTests
      .filter((row) => !notShareable(row, userId))
      .map((row): ShareableItem => ({
        id: row.id,
        name: row.name,
        // The skills when the row has them: `subtest` says "all" for any mix, which
        // would list a reading-and-writing test as something it is not.
        meta: `${row.skills?.join(", ") ?? row.subtest} · ${row.difficulty} · ${day(row.startedAt)}`,
      })),
    taxiSets: ownSets
      // A set still generating has no questions to share yet, and `shareContent` refuses
      // it — so the picker must not list it either.
      .filter((row) => !notShareable(row, userId) && row.status === "ready")
      .map((row): ShareableItem => ({
        id: row.id,
        name: row.name,
        meta: `${row.questionCount} questions · ${row.difficulty} · ${day(row.createdAt)}`,
      })),
  }
}

/**
 * Every private share, for the Shared content panel.
 *
 * An admin sees all of them and anyone else sees only their own, the same widening
 * `/api/jobs/history` does, and the answer says which it sent so the client never has to
 * infer a role for itself. Revoking stays the sharer's alone, so an admin looking at
 * somebody else's row is reading, not managing.
 */
export async function listPrivateShares(userId: string, isAdmin: boolean) {
  const rows = await db
    .select({
      id: contentShares.id,
      lectureId: contentShares.lectureId,
      testSessionId: contentShares.testSessionId,
      taxiSetId: contentShares.taxiSetId,
      fromUserId: contentShares.fromUserId,
      toUserId: contentShares.toUserId,
      status: contentShares.status,
      note: contentShares.note,
      createdAt: contentShares.createdAt,
      respondedAt: contentShares.respondedAt,
      lectureName: lectures.name,
      testName: testSessions.name,
      taxiTitle: taxiExamSets.title,
      fromName: fromUser.name,
      fromEmail: fromUser.email,
      toName: toUser.name,
      toEmail: toUser.email,
    })
    .from(contentShares)
    .leftJoin(lectures, eq(lectures.id, contentShares.lectureId))
    .leftJoin(testSessions, eq(testSessions.id, contentShares.testSessionId))
    .leftJoin(taxiExamSets, eq(taxiExamSets.id, contentShares.taxiSetId))
    .leftJoin(fromUser, eq(fromUser.id, contentShares.fromUserId))
    .leftJoin(toUser, eq(toUser.id, contentShares.toUserId))
    .where(
      isAdmin
        ? undefined
        : or(eq(contentShares.fromUserId, userId), eq(contentShares.toUserId, userId)),
    )
    .orderBy(desc(contentShares.createdAt))

  return {
    scope: isAdmin ? ("all" as const) : ("own" as const),
    shares: rows.map((row) => ({
      id: row.id,
      kind: shareKind(row),
      title: row.lectureName ?? row.testName ?? row.taxiTitle ?? "Deleted content",
      status: row.status as ShareStatus,
      note: row.note,
      from: { name: row.fromName, email: row.fromEmail },
      to: { name: row.toName, email: row.toEmail },
      /** Whether the viewer is the one who shared it, and so may take it back. */
      mine: row.fromUserId === userId,
      /**
       * Whether the viewer is the one it was shared with.
       *
       * Not the negation of `mine`: an admin's list carries other people's shares, where
       * the viewer is neither side, so the table would otherwise mark a stranger "(you)".
       */
      receivedByMe: row.toUserId === userId,
      createdAt: row.createdAt.toISOString(),
      respondedAt: row.respondedAt?.toISOString() ?? null,
    })),
  }
}
