import { describe, expect, it, vi } from "vitest"
import type { Response } from "express"
import { requirePro, type AuthRequest } from "./middleware.js"

function call(role: string | null | undefined) {
  const req = {
    user: role === undefined ? undefined : { id: "u", email: "e", role },
  } as AuthRequest
  const json = vi.fn()
  const res = { status: vi.fn().mockReturnValue({ json }) } as unknown as Response
  const next = vi.fn()

  requirePro(req, res, next)
  return { res, json, next }
}

describe("requirePro", () => {
  it("allows a pro", () => {
    const { next, res } = call("pro")
    expect(next).toHaveBeenCalledOnce()
    expect(res.status).not.toHaveBeenCalled()
  })

  it("allows an admin", () => {
    const { next, res } = call("admin")
    expect(next).toHaveBeenCalledOnce()
    expect(res.status).not.toHaveBeenCalled()
  })

  it("refuses an ordinary user with PRO_REQUIRED", () => {
    const { next, res, json } = call("user")
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(403)
    expect(json).toHaveBeenCalledWith({
      error: "YKI exam is part of the Pro account. Upgrade to Pro to use it.",
      code: "PRO_REQUIRED",
    })
  })

  it("refuses a request with no role", () => {
    const { next, res } = call(null)
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(403)
  })

  it("refuses a request with no user", () => {
    const { next, res } = call(undefined)
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(403)
  })
})
