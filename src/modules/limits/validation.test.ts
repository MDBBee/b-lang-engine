import { describe, expect, it } from "vitest"
import { recordingCapSchema, roleLimitsSchema } from "./validation.js"

describe("roleLimitsSchema", () => {
  it("accepts a subset of the activities, which the User panel sends", () => {
    const parsed = roleLimitsSchema.safeParse({
      role: "user",
      window: "day",
      limits: { lecture: 5, test: null, "taxi-exam": null },
    })
    expect(parsed.success).toBe(true)
  })

  it("accepts the full set an admin sends for Pro", () => {
    const parsed = roleLimitsSchema.safeParse({
      role: "pro",
      window: "week",
      limits: {
        lecture: 5,
        test: 5,
        "taxi-exam": 5,
        "yki-exam": 2,
        "yki-grading": 2,
      },
    })
    expect(parsed.success).toBe(true)
  })

  it("still refuses an unknown activity", () => {
    const parsed = roleLimitsSchema.safeParse({
      role: "user",
      window: "day",
      limits: { nonsense: 5 },
    })
    expect(parsed.success).toBe(false)
  })
})

describe("recordingCapSchema", () => {
  it("accepts the ceiling and refuses one second over it", () => {
    expect(recordingCapSchema.safeParse({ maxRecordingSeconds: 180 }).success).toBe(true)
    expect(recordingCapSchema.safeParse({ maxRecordingSeconds: 181 }).success).toBe(false)
  })

  it("refuses under ten seconds", () => {
    expect(recordingCapSchema.safeParse({ maxRecordingSeconds: 9 }).success).toBe(false)
  })
})
