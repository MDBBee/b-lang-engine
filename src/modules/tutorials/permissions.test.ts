import { describe, expect, it } from "vitest"
import { canManageTutorial } from "./permissions.js"

describe("tutorial management permissions", () => {
  it("allows a lecture owner to manage their tutorial", () => {
    expect(canManageTutorial({ userId: "owner", isDefault: false }, "owner", false)).toBe(true)
  })

  it("allows admins to manage shared default tutorials", () => {
    expect(canManageTutorial({ userId: "owner", isDefault: true }, "admin", true)).toBe(true)
  })

  it("does not allow regular viewers to manage shared defaults", () => {
    expect(canManageTutorial({ userId: "owner", isDefault: true }, "viewer", false)).toBe(false)
  })

  it("does not allow admins to manage another user's private lecture", () => {
    expect(canManageTutorial({ userId: "owner", isDefault: false }, "admin", true)).toBe(false)
  })

  it("does not allow a non-admin owner to manage their published lecture", () => {
    expect(canManageTutorial({ userId: "owner", isDefault: true }, "owner", false)).toBe(false)
  })
})
