import { describe, expect, it } from "vitest"
import { repeatMessage, splitByHistory } from "./exam-repeats.js"

describe("splitByHistory", () => {
  it("separates new, unfinished and finished questions", () => {
    const history = new Map([
      ["b", false],
      ["c", true],
    ])
    expect(splitByHistory(["a", "b", "c"], (id) => id, history)).toEqual({
      fresh: ["a"],
      unfinished: ["b"],
      finished: ["c"],
    })
  })
})

describe("repeatMessage", () => {
  it("says when nothing new is left", () => {
    const message = repeatMessage({ requested: 10, fresh: 0, unfinished: 0 }, "question")
    expect(message).toContain("no new ones left")
    expect(message).not.toContain("never fully answered")
  })

  it("says how many are new and how many were left unfinished", () => {
    const message = repeatMessage({ requested: 10, fresh: 4, unfinished: 2 }, "question")
    expect(message).toContain("Only 4 of the 10 questions would be new.")
    expect(message).toContain("2 earlier questions were never fully answered")
  })
})
