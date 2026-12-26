import { beforeEach, describe, expect, it } from "vitest"
import { consume, resetRateLimits } from "./rate-limit.js"
import { ADMIN_TIER_ROW_ID } from "../runtime-flags.js"
import { ADMIN_TIER_ID } from "../../modules/settings/service.js"

describe("rate limit window", () => {
  beforeEach(() => {
    resetRateLimits()
  })

  it("allows requests up to the limit", () => {
    const now = 1_000_000
    for (let i = 1; i <= 5; i++) {
      expect(consume("user-a", 5, now).allowed).toBe(true)
    }
  })

  it("refuses the request past the limit", () => {
    const now = 1_000_000
    for (let i = 0; i < 5; i++) consume("user-a", 5, now)
    expect(consume("user-a", 5, now).allowed).toBe(false)
  })

  it("counts each user separately", () => {
    const now = 1_000_000
    for (let i = 0; i < 5; i++) consume("user-a", 5, now)

    expect(consume("user-a", 5, now).allowed).toBe(false)
    expect(consume("user-b", 5, now).allowed).toBe(true)
  })

  it("reports the remaining allowance", () => {
    const now = 1_000_000
    expect(consume("user-a", 3, now).remaining).toBe(2)
    expect(consume("user-a", 3, now).remaining).toBe(1)
    expect(consume("user-a", 3, now).remaining).toBe(0)
  })

  it("never reports a negative remaining allowance", () => {
    const now = 1_000_000
    for (let i = 0; i < 8; i++) consume("user-a", 3, now)
    expect(consume("user-a", 3, now).remaining).toBe(0)
  })

  it("starts a fresh window once the old one has passed", () => {
    const now = 1_000_000
    for (let i = 0; i < 5; i++) consume("user-a", 5, now)
    expect(consume("user-a", 5, now).allowed).toBe(false)

    const later = now + 60_001
    const next = consume("user-a", 5, later)
    expect(next.allowed).toBe(true)
    expect(next.remaining).toBe(4)
  })

  it("keeps the reset time fixed within one window", () => {
    const now = 1_000_000
    const first = consume("user-a", 5, now)
    const second = consume("user-a", 5, now + 1_000)
    expect(second.resetAt).toBe(first.resetAt)
  })
})

describe("admin tier id", () => {
  it("matches the settings module's value", () => {
    expect(ADMIN_TIER_ROW_ID).toBe(ADMIN_TIER_ID)
  })
})
