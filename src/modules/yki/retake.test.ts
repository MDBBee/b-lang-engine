import { describe, expect, it } from "vitest"
import { examFinished } from "./retake.service.js"

const rows = (...statuses: string[]) => statuses.map((status) => ({ status }))

describe("examFinished", () => {
  it("accepts four parts that are handed in or graded", () => {
    expect(examFinished(rows("graded", "submitted", "graded", "graded"))).toBe(true)
  })

  it("refuses an exam with a part still open", () => {
    expect(examFinished(rows("graded", "graded", "graded", "in_progress"))).toBe(false)
  })

  it("refuses an exam with parts not started", () => {
    expect(examFinished(rows("graded", "graded"))).toBe(false)
  })
})
