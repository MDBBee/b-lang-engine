import { describe, expect, it } from "vitest"
import {
  contentColumns,
  notShareable,
  refuseRespond,
  refuseShare,
  shareKind,
  uniqueCopyName,
  unreadCounts,
} from "./permissions.js"

describe("shareKind", () => {
  it("reads the kind back from whichever column is set", () => {
    expect(shareKind({ lectureId: "l1", testSessionId: null, taxiSetId: null })).toBe("lecture")
    expect(shareKind({ lectureId: null, testSessionId: "t1", taxiSetId: null })).toBe("test")
    expect(shareKind({ lectureId: null, testSessionId: null, taxiSetId: "s1" })).toBe("taxi-set")
  })

  it("round-trips through contentColumns", () => {
    expect(shareKind(contentColumns("test", "t1"))).toBe("test")
    expect(contentColumns("lecture", "l1")).toEqual({
      lectureId: "l1",
      testSessionId: null,
      taxiSetId: null,
    })
  })
})

describe("refuseShare", () => {
  const owner = { userId: "me", isDefault: false, copiedFrom: null }

  it("allows an owner sharing their own private original", () => {
    expect(refuseShare(owner, "me", "you")).toBeNull()
  })

  it("refuses content the sharer does not own, before anything else", () => {
    // Ownership first: a non-owner must learn nothing about the content itself.
    expect(refuseShare({ userId: "someone", isDefault: true }, "me", "me")).toBe("NOT_OWNER")
  })

  it("refuses sharing with yourself", () => {
    expect(refuseShare(owner, "me", "me")).toBe("SELF_SHARE")
  })

  it("refuses content that is already public", () => {
    expect(refuseShare({ ...owner, isDefault: true }, "me", "you")).toBe("ALREADY_PUBLIC")
  })

  it("refuses passing on a copy received from someone else", () => {
    expect(refuseShare({ ...owner, copiedFrom: "original" }, "me", "you")).toBe("NOT_ORIGINAL")
  })
})

describe("notShareable", () => {
  it("is what the picker lists: null means shareable", () => {
    expect(notShareable({ userId: "me", isDefault: false, copiedFrom: null }, "me")).toBeNull()
  })

  it("agrees with refuseShare on every reason that is not about the recipient", () => {
    const cases = [
      { userId: "someone", isDefault: false, copiedFrom: null },
      { userId: "me", isDefault: true, copiedFrom: null },
      { userId: "me", isDefault: false, copiedFrom: "original" },
    ]
    for (const content of cases) {
      expect(notShareable(content, "me")).toBe(refuseShare(content, "me", "you"))
    }
  })

  it("says nothing about the recipient, which is refuseShare's job", () => {
    expect(notShareable({ userId: "me" }, "me")).toBeNull()
    expect(refuseShare({ userId: "me" }, "me", "me")).toBe("SELF_SHARE")
  })
})

describe("refuseRespond", () => {
  it("lets the recipient answer a pending offer", () => {
    expect(refuseRespond({ toUserId: "me", status: "pending" }, "me")).toBeNull()
  })

  it("refuses anyone but the recipient", () => {
    expect(refuseRespond({ toUserId: "you", status: "pending" }, "me")).toBe("NOT_RECIPIENT")
  })

  it("refuses a second answer", () => {
    expect(refuseRespond({ toUserId: "me", status: "accepted" }, "me")).toBe("ALREADY_ANSWERED")
    expect(refuseRespond({ toUserId: "me", status: "declined" }, "me")).toBe("ALREADY_ANSWERED")
  })
})

describe("unreadCounts", () => {
  it("counts offers waiting on me and answers I have not read", () => {
    const rows = [
      { toUserId: "me", status: "pending", sharerSeenAt: null },
      { toUserId: "me", status: "accepted", sharerSeenAt: null },
      { toUserId: "you", status: "accepted", sharerSeenAt: null },
      { toUserId: "you", status: "declined", sharerSeenAt: new Date() },
      { toUserId: "you", status: "pending", sharerSeenAt: null },
    ]
    expect(unreadCounts(rows, "me")).toEqual({ incoming: 1, outgoing: 1, total: 2 })
  })

  it("is zero on an empty list", () => {
    expect(unreadCounts([], "me")).toEqual({ incoming: 0, outgoing: 0, total: 0 })
  })
})

describe("uniqueCopyName", () => {
  it("keeps the name when it is free", () => {
    expect(uniqueCopyName("Bussi", new Set())).toBe("Bussi")
  })

  it("steps past every name already taken", () => {
    expect(uniqueCopyName("Bussi", new Set(["Bussi"]))).toBe("Bussi (2)")
    expect(uniqueCopyName("Bussi", new Set(["Bussi", "Bussi (2)", "Bussi (3)"]))).toBe("Bussi (4)")
  })
})
