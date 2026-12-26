export type ShareKind = "lecture" | "test" | "taxi-set"

export type ShareContentColumns = {
  lectureId: string | null
  testSessionId: string | null
  taxiSetId: string | null
}

export function shareKind(row: ShareContentColumns): ShareKind {
  if (row.lectureId) return "lecture"
  if (row.testSessionId) return "test"
  return "taxi-set"
}

export function contentColumns(kind: ShareKind, contentId: string): ShareContentColumns {
  return {
    lectureId: kind === "lecture" ? contentId : null,
    testSessionId: kind === "test" ? contentId : null,
    taxiSetId: kind === "taxi-set" ? contentId : null,
  }
}

export type ShareRefusal = "NOT_OWNER" | "SELF_SHARE" | "ALREADY_PUBLIC" | "NOT_ORIGINAL"

export type ShareableContent = { userId: string; isDefault?: boolean; copiedFrom?: string | null }

export function notShareable(content: ShareableContent, sharerId: string): ShareRefusal | null {
  if (content.userId !== sharerId) return "NOT_OWNER"
  if (content.isDefault) return "ALREADY_PUBLIC"
  if (content.copiedFrom) return "NOT_ORIGINAL"
  return null
}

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

export function refuseRespond(
  share: { toUserId: string; status: string },
  userId: string,
): RespondRefusal | null {
  if (share.toUserId !== userId) return "NOT_RECIPIENT"
  if (share.status !== "pending") return "ALREADY_ANSWERED"
  return null
}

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

export function uniqueCopyName(name: string, taken: Set<string>): string {
  if (!taken.has(name)) return name
  for (let n = 2; ; n += 1) {
    const candidate = `${name} (${n})`
    if (!taken.has(candidate)) return candidate
  }
}
