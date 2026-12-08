import { describe, expect, it } from "vitest"
import { isBlocked } from "./blocks.js"

describe("isBlocked", () => {
  const hour = 60 * 60 * 1000

  it("is false when no block was ever applied", () => {
    expect(isBlocked({ blockedAt: null, blockedUntil: null })).toBe(false)
  })

  it("is true indefinitely when there is no end instant", () => {
    expect(isBlocked({ blockedAt: new Date(), blockedUntil: null })).toBe(true)
  })

  it("is true while the end instant is still ahead", () => {
    expect(isBlocked({ blockedAt: new Date(), blockedUntil: new Date(Date.now() + hour) })).toBe(
      true,
    )
  })

  it("is false once the end instant has passed", () => {
    expect(
      isBlocked({
        blockedAt: new Date(Date.now() - 2 * hour),
        blockedUntil: new Date(Date.now() - hour),
      }),
    ).toBe(false)
  })

  it("ignores an end instant with no block behind it", () => {
    expect(isBlocked({ blockedAt: null, blockedUntil: new Date(Date.now() + hour) })).toBe(false)
  })
})
