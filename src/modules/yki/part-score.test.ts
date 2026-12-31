import { describe, expect, it } from "vitest"
import { partScore } from "./attempts.service.js"

describe("partScore", () => {
  it("prefers the graded percentage over the closed one", () => {
    const result = { percentage: 80, closed: { total: 5, percentage: 60 } }
    expect(partScore(result)).toEqual({ percentage: 80, estimatedLevel: null })
  })

  it("reports the estimated level of an open part", () => {
    const result = { closed: { total: 0, percentage: 0 }, overall: { estimatedLevel: "3" } }
    expect(partScore(result)).toEqual({ percentage: null, estimatedLevel: "3" })
  })

  it("reports nothing before a result exists", () => {
    expect(partScore(null)).toEqual({ percentage: null, estimatedLevel: null })
  })
})
