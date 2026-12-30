import { describe, expect, it, vi } from "vitest"
import type { Response } from "express"
import { requireAdmin, type AuthRequest } from "./middleware.js"

function call(role?: string) {
  const req = { user: role && { id: "u", email: "e", role } } as AuthRequest
  const json = vi.fn()
  const res = { status: vi.fn().mockReturnValue({ json }) } as unknown as Response
  const next = vi.fn()

  requireAdmin(req, res, next)
  return { res, json, next }
}

describe("requireAdmin", () => {
  it("allows an admin", () => {
    expect(call("admin").next).toHaveBeenCalledOnce()
  })

  it.each(["user", "pro", undefined])("refuses %s", (role) => {
    const { res, json, next } = call(role)
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(403)
    expect(json).toHaveBeenCalledWith(expect.objectContaining({ code: "FORBIDDEN" }))
  })
})
