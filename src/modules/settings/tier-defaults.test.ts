import { describe, expect, it } from "vitest"
import { ADMIN_TIER_ID } from "./service.js"
import { TIER_ROLES, isTierRole, pickDefault, tierRowId } from "./tier-defaults.js"

const fallback = { provider: "openrouter", model: "catalogue-default" }

describe("tierRowId", () => {
  it("agrees with the admin row id the rest of the app imports", () => {
    expect(tierRowId("admin")).toBe(ADMIN_TIER_ID)
  })

  it("names one row per account type", () => {
    expect(TIER_ROLES.map(tierRowId)).toEqual(["__user_tier__", "__pro_tier__"])
  })
})

describe("isTierRole", () => {
  it("accepts the stampable account types and refuses admin", () => {
    expect(isTierRole("user")).toBe(true)
    expect(isTierRole("pro")).toBe(true)
    expect(isTierRole("admin")).toBe(false)
    expect(isTierRole("nobody")).toBe(false)
  })
})

describe("pickDefault", () => {
  it("takes the account's own choice first", () => {
    const choice = pickDefault(
      [
        { value: { provider: "openrouter", model: "own" }, model: "own", allowed: true },
        { value: { provider: "openrouter", model: "tier" }, model: "tier", allowed: true },
        { value: { provider: "openrouter", model: "app" }, model: "app", allowed: true },
      ],
      fallback,
    )
    expect(choice).toEqual({ provider: "openrouter", model: "own" })
  })

  it("falls to the tier default when the account chose nothing", () => {
    const choice = pickDefault(
      [
        { value: { provider: "openrouter", model: "" }, model: "", allowed: true },
        { value: { provider: "openrouter", model: "tier" }, model: "tier", allowed: true },
        { value: { provider: "openrouter", model: "app" }, model: "app", allowed: true },
      ],
      fallback,
    )
    expect(choice).toEqual({ provider: "openrouter", model: "tier" })
  })

  it("skips an admin model locked for this account rather than running it", () => {
    const choice = pickDefault(
      [
        { value: { provider: "openrouter", model: "" }, model: "", allowed: true },
        { value: { provider: "openrouter", model: "" }, model: "", allowed: true },
        { value: { provider: "openrouter", model: "app" }, model: "app", allowed: false },
      ],
      fallback,
    )
    expect(choice).toEqual(fallback)
  })

  it("keeps the tier default when only the admin model is locked", () => {
    const choice = pickDefault(
      [
        { value: { provider: "openrouter", model: "" }, model: "", allowed: true },
        { value: { provider: "ollama", model: "tier" }, model: "tier", allowed: true },
        { value: { provider: "openrouter", model: "app" }, model: "app", allowed: false },
      ],
      fallback,
    )
    expect(choice).toEqual({ provider: "ollama", model: "tier" })
  })

  it("falls back when every candidate is locked", () => {
    const choice = pickDefault(
      [
        { value: { provider: "openrouter", model: "own" }, model: "own", allowed: false },
        { value: { provider: "openrouter", model: "tier" }, model: "tier", allowed: false },
        { value: { provider: "openrouter", model: "app" }, model: "app", allowed: false },
      ],
      fallback,
    )
    expect(choice).toEqual(fallback)
  })

  it("carries the winning row's voices, so TTS does not mix two rows", () => {
    const choice = pickDefault(
      [
        { value: { provider: "openrouter", model: "", voice: null }, model: "", allowed: true },
        {
          value: { provider: "openrouter", model: "tier", voice: "aino" },
          model: "tier",
          allowed: true,
        },
        {
          value: { provider: "openrouter", model: "app", voice: "kalle" },
          model: "app",
          allowed: true,
        },
      ],
      { provider: "server", model: "piper", voice: null },
    )
    expect(choice).toEqual({ provider: "openrouter", model: "tier", voice: "aino" })
  })

  it("falls back when there are no candidates at all", () => {
    expect(pickDefault([], fallback)).toEqual(fallback)
  })
})
