import { describe, expect, it } from "vitest"
import { offeredTo } from "./catalogue.js"

const both = { proLocked: true, userLocked: true }

describe("offeredTo", () => {
  it("lets an admin choose a model locked against everyone else", () => {
    expect(offeredTo(both, "admin")).toBe(true)
  })

  it("holds each account type to its own lock", () => {
    expect(offeredTo({ proLocked: false, userLocked: true }, "pro")).toBe(true)
    expect(offeredTo({ proLocked: false, userLocked: true }, "user")).toBe(false)
    expect(offeredTo({ proLocked: true, userLocked: false }, "pro")).toBe(false)
    expect(offeredTo({ proLocked: true, userLocked: false }, "user")).toBe(true)
  })

  it("treats a missing role as an ordinary account", () => {
    expect(offeredTo(both, undefined)).toBe(false)
  })
})
