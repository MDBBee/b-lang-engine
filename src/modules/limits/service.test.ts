import { beforeEach, describe, expect, it, vi } from "vitest"
import { roleLimits, user, userLimits, userUsage } from "../../core/database/schema.js"

const state = vi.hoisted(() => ({ rows: new Map<unknown, Record<string, unknown>[]>() }))

vi.mock("../../core/database/index.js", () => ({
  db: {
    select: () => ({
      from: (table: unknown) => ({
        where: () => ({ limit: async () => state.rows.get(table) ?? [] }),
      }),
    }),
    update: () => ({
      set: () => ({ where: () => ({ returning: async () => [{ id: "usage" }] }) }),
    }),
  },
}))

const { assertWithinLimit, limitState } = await import("./service.js")

const DAY_MS = 24 * 60 * 60 * 1000

function given(input: {
  role?: string
  roleCap?: number
  ownCap?: number | null
  used?: number
  since?: Date
}) {
  const { role = "user", roleCap, ownCap, used = 0, since = new Date() } = input
  state.rows.set(user, [{ role }])
  state.rows.set(roleLimits, roleCap === undefined ? [] : [{ maxCount: roleCap, window: "day" }])
  state.rows.set(userLimits, ownCap === undefined ? [] : [{ maxCount: ownCap, window: "day" }])
  state.rows.set(userUsage, [{ testCount: used, testWindowStart: since }])
}

beforeEach(() => state.rows.clear())

describe("limits", () => {
  it("allows a user below the cap", async () => {
    given({ roleCap: 5, used: 4 })
    await expect(assertWithinLimit("u", "test")).resolves.toBeUndefined()
  })

  it("refuses a user who has reached the cap", async () => {
    given({ roleCap: 5, used: 5 })
    await expect(assertWithinLimit("u", "test")).rejects.toMatchObject({
      status: 429,
      code: "ROLE_LIMIT_REACHED",
    })
  })

  it("never limits an admin", async () => {
    given({ role: "admin", roleCap: 1, used: 9 })
    expect(await limitState("u", "test")).toBeNull()
  })

  it("has no limit when none is set", async () => {
    given({ used: 100 })
    expect(await limitState("u", "test")).toBeNull()
  })

  it("lets a person's own cap replace the role's", async () => {
    given({ roleCap: 5, ownCap: 10, used: 6 })
    expect(await limitState("u", "test")).toMatchObject({ maxCount: 10, remaining: 4 })
  })

  it("lets a person be unlimited although the role is capped", async () => {
    given({ roleCap: 5, ownCap: null, used: 6 })
    expect(await limitState("u", "test")).toBeNull()
  })

  it("starts again from zero once the window has passed", async () => {
    given({ roleCap: 5, used: 5, since: new Date(Date.now() - DAY_MS - 1000) })
    expect(await limitState("u", "test")).toMatchObject({ used: 0, remaining: 5 })
  })
})
