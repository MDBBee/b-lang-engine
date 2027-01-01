import { describe, expect, it, vi } from "vitest"
import type { Request, Response } from "express"
import { ZodError, z } from "zod"
import { APIError } from "openai"
import { errorHandler } from "./error-handler.js"
import { StorageError } from "../storage/s3.js"

function run(err: unknown) {
  const json = vi.fn()
  const end = vi.fn()
  const res = {
    headersSent: false,
    status: vi.fn(() => res),
    json,
    end,
  } as unknown as Response & { headersSent: boolean }
  const req = { method: "GET", originalUrl: "/api/thing" } as Request

  errorHandler()(err as Error, req, res, vi.fn())
  return {
    res,
    status: (res.status as ReturnType<typeof vi.fn>).mock.calls[0]?.[0],
    body: json.mock.calls[0]?.[0],
    end,
  }
}

const zodError = () => {
  try {
    z.object({ name: z.string() }).parse({})
    throw new Error("unreachable")
  } catch (err) {
    return err as ZodError
  }
}

describe("errorHandler", () => {
  it("maps a Zod failure to 400 VALIDATION_ERROR with the first issue's message", () => {
    const { status, body } = run(zodError())
    expect(status).toBe(400)
    expect(body.code).toBe("VALIDATION_ERROR")
    expect(body.error).toBeTruthy()
  })

  it("honours a module error's own status and code", () => {
    const err = Object.assign(new Error("Vocabulary item not found"), {
      status: 404,
      code: "NOT_FOUND",
    })
    expect(run(err)).toMatchObject({
      status: 404,
      body: { error: "Vocabulary item not found", code: "NOT_FOUND" },
    })
  })

  it("reads statusCode when status is absent", () => {
    const err = Object.assign(new Error("nope"), { statusCode: 409, code: "CONFLICT" })
    expect(run(err).status).toBe(409)
  })

  it("ignores a non-numeric status and answers 500", () => {
    const err = Object.assign(new Error("boom"), { status: "INTERNAL_SERVER_ERROR" })
    expect(run(err).status).toBe(500)
  })

  it("replaces a 5xx message but keeps the code", () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const { status, body } = run(
      Object.assign(new Error("connect ECONNREFUSED 10.0.0.1:5432"), {
        status: 502,
        code: "UPSTREAM",
      }),
    )
    expect(status).toBe(502)
    expect(body.code).toBe("UPSTREAM")
    expect(body.error).not.toContain("ECONNREFUSED")
  })

  it("tells the user when the model is rate limited", () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const err = APIError.generate(429, {}, "Too many requests", new Headers())
    const { status, body } = run(err)
    expect(status).toBe(429)
    expect(body.code).toBe("MODEL_RATE_LIMITED")
    expect(body.error).toContain("429")
  })

  it("keeps a 5xx message that explains a model failure", () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const err = Object.assign(new Error("The model returned no translation."), {
      status: 502,
      code: "TRANSLATION_FAILED",
    })
    expect(run(err).body.error).toBe("The model returned no translation.")
  })

  it("keeps a 4xx message, which is written for the caller", () => {
    const err = Object.assign(new Error("That name is taken"), {
      status: 409,
      code: "TEST_NAME_TAKEN",
    })
    expect(run(err).body.error).toBe("That name is taken")
  })

  it("ignores a status on an error carrying no code, so a provider 401 is a 500", () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const providerError = Object.assign(
      new Error('401 {"error":{"message":"No auth credentials found"}}'),
      {
        status: 401,
      },
    )
    const { status, body } = run(providerError)
    expect(status).toBe(500)
    expect(body.code).toBe("INTERNAL_ERROR")
    expect(body.error).not.toContain("No auth credentials")
  })

  it("defaults an unrecognised error to 500 INTERNAL_ERROR", () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    expect(run(new Error("unexpected"))).toMatchObject({
      status: 500,
      body: { code: "INTERNAL_ERROR" },
    })
  })

  it("turns a storage 403 into 404 FILE_NOT_FOUND", () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const { status, body } = run(new StorageError("Access Denied", "S3_DOWNLOAD_FAILED", 403))
    expect(status).toBe(404)
    expect(body.code).toBe("FILE_NOT_FOUND")
    expect(body.error).not.toContain("Access Denied")
  })

  it("turns any other storage failure into 502 STORAGE_UNAVAILABLE", () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    expect(run(new StorageError("timeout", "S3_DOWNLOAD_FAILED", 500)).body.code).toBe(
      "STORAGE_UNAVAILABLE",
    )
  })

  it("ends the response instead of writing a body once headers are sent", () => {
    const json = vi.fn()
    const end = vi.fn()
    const res = { headersSent: true, status: vi.fn(), json, end } as unknown as Response
    errorHandler()(
      new Error("mid-stream"),
      { method: "GET", originalUrl: "/x" } as Request,
      res,
      vi.fn(),
    )
    expect(end).toHaveBeenCalledOnce()
    expect(json).not.toHaveBeenCalled()
  })
})
