import { DrizzleQueryError } from "drizzle-orm"
import { APIError } from "openai"
import { describe, expect, it, vi } from "vitest"
import { LLMError } from "./client.js"
import { describeModelFailure, INTERNAL_MESSAGE, publicReason } from "./failure.js"

const provider = (status: number, message: string) =>
  APIError.generate(status, { error: { message } }, message, new Headers())

describe("describeModelFailure", () => {
  it("names the model and the 429 when it is rate limited", () => {
    const failure = describeModelFailure("acme/model", provider(429, "Too many requests"))
    expect(failure).toMatchObject({ code: "MODEL_RATE_LIMITED", status: 429 })
    expect(failure.message).toContain("acme/model is rate limited (429)")
  })

  it("recognises an exhausted quota", () => {
    const error = new LLMError("used up", "QUOTA_EXCEEDED")
    expect(describeModelFailure("acme/model", error).code).toBe("MODEL_QUOTA_EXCEEDED")
  })

  it("keeps the provider's reason when the model cannot do the work", () => {
    const failure = describeModelFailure("acme/model", provider(404, "No endpoints found"))
    expect(failure).toMatchObject({ code: "MODEL_FAILED", status: 502 })
    expect(failure.message).toContain("No endpoints found")
  })
})

describe("publicReason", () => {
  it("hides a database error", () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const error = new DrizzleQueryError("select secret from user", [], new Error("down"))
    expect(publicReason(error)).toBe(INTERNAL_MESSAGE)
  })
})
