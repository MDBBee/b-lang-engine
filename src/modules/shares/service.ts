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
  title: string
  note: string | null
  person: { name: string | null; email: string | null }
  openId: string | null
  createdAt: string
  respondedAt: string | null
  seen: boolean
}

const fromUser = alias(user, "share_from_user")
const toUser = alias(user, "share_to_user")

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
      openId:
        !incoming || row.status !== "accepted" ? null : kind === "test" ? row.copyId : contentId,
      createdAt: row.createdAt.toISOString(),
      respondedAt: row.respondedAt?.toISOString() ?? null,
      seen: Boolean(row.sharerSeenAt),
    }
  })

  return { notifications, unread: unreadCounts(rows, userId) }
}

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
  const copyId = kind === "test" ? (await copyTestForUser(share.testSessionId!, userId)).id : null

  const [accepted] = await db
    .update(contentShares)
    .set({ status: "accepted", respondedAt: new Date(), sharerSeenAt: null, copyId })
    .where(eq(contentShares.id, shareId))
    .returning()

  return {
    status: accepted.status,
    openId: kind === "test" ? copyId : kind === "lecture" ? share.lectureId : share.taxiSetId,
    kind,
  }
}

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

export async function revokeShare(userId: string, shareId: string) {
  const [share] = await db
    .select({
      id: contentShares.id,
      status: contentShares.status,
      copyId: contentShares.copyId,
    })
    .from(contentShares)
    .where(and(eq(contentShares.id, shareId), eq(contentShares.fromUserId, userId)))
    .limit(1)
  if (!share) return null

  if (share.status !== "accepted" && !share.copyId) {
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
  meta: string
}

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
        meta: `${row.skills?.join(", ") ?? row.subtest} · ${row.difficulty} · ${day(row.startedAt)}`,
      })),
    taxiSets: ownSets
      .filter((row) => !notShareable(row, userId) && row.status === "ready")
      .map((row): ShareableItem => ({
        id: row.id,
        name: row.name,
        meta: `${row.questionCount} questions · ${row.difficulty} · ${day(row.createdAt)}`,
      })),
  }
}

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
      mine: row.fromUserId === userId,
      receivedByMe: row.toUserId === userId,
      createdAt: row.createdAt.toISOString(),
      respondedAt: row.respondedAt?.toISOString() ?? null,
    })),
  }
}
