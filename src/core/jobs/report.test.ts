import { describe, expect, it } from "vitest"
import { failureCause, jobReport } from "./report.js"

const DAILY =
  "S2.1 Pro Free (free) could not speak this: Rate limit exceeded: free-models-per-day. Add 5 credits to unlock 1000 free model requests per day: https://openrouter.a. Try again, or ask an admin to choose another TTS model in Settings."

describe("failureCause", () => {
  it.each([
    [DAILY, "quota"],
    ["402 This request requires more credits, or fewer max_tokens.", "credits"],
    ["Could not parse response content as the length limit was reached", "output_limit"],
    ["429 Provider returned error", "rate_limit"],
    ["Request timed out.", "timeout"],
    ["Connection error.", "network"],
    ["fetch failed", "network"],
    ["404 No endpoints found that can handle the requested parameters.", "model"],
    ["401 User not found.", "setup"],
    ["interrupted", "restart"],
    ["502 Provider returned error", "provider"],
    ["Something odd", "unknown"],
  ])("reads %s", (reason, cause) => {
    expect(failureCause(reason)).toBe(cause)
  })
})

describe("jobReport", () => {
  const done = { status: "done", total: 28, error: null }

  it("does not count a task without its recording as complete", () => {
    const report = jobReport({
      ...done,
      result: { saved: 28, audioFailed: 10, failures: [{ item: "Listening", reason: DAILY }] },
    })
    expect(report).toMatchObject({
      outcome: "incomplete",
      completed: 18,
      missingAudio: 10,
      cause: "quota",
    })
  })

  it("reads an older row that kept no reason", () => {
    const report = jobReport({ ...done, result: { saved: 28, audioFailed: 1, lastFailure: null } })
    expect(report).toMatchObject({ outcome: "incomplete", completed: 27, cause: null })
  })

  it("reads a stopped run as cancelled even where it was stored as done", () => {
    const report = jobReport({ ...done, result: { saved: 1, cancelled: true } })
    expect(report).toMatchObject({ outcome: "cancelled", completed: 1 })
  })

  it("reads a taxi exam's failed sections", () => {
    const report = jobReport({
      ...done,
      result: { savedCount: 20, failures: [{ sectionTitle: "Safety", message: "fetch failed" }] },
    })
    expect(report).toMatchObject({ outcome: "incomplete", completed: 20, cause: "network" })
    expect(report.failures[0]!.item).toBe("Safety")
  })

  it("calls a job with nothing to count complete", () => {
    expect(jobReport({ ...done, total: 0, result: { lectureId: "x" } }).outcome).toBe("complete")
  })
})
