import { describe, expect, it } from "vitest"
import { drawTasks, type DrawCandidate, tasksPerAttempt } from "./blueprint.js"

function pool(taskType: DrawCandidate["taskType"], count: number, prefix: string): DrawCandidate[] {
  return Array.from({ length: count }, (_, i) => ({ id: `${prefix}${i}`, taskType }))
}

const readingPool = [
  ...pool("true_false", 4, "tf"),
  ...pool("multiple_choice", 5, "mc"),
  ...pool("short_answer", 5, "sa"),
]

const first = () => 0

describe("drawTasks", () => {
  it("draws the blueprint's counts in the blueprint's order", () => {
    const { drawn, short } = drawTasks("reading", readingPool, new Map(), first)

    expect(short).toEqual([])
    expect(drawn).toHaveLength(tasksPerAttempt("reading"))
    expect(drawn.map((task) => task.taskType)).toEqual([
      "true_false",
      "true_false",
      "multiple_choice",
      "multiple_choice",
      "multiple_choice",
      "short_answer",
      "short_answer",
      "short_answer",
    ])
  })

  it("never draws the same task twice in one attempt", () => {
    const { drawn } = drawTasks("reading", readingPool, new Map(), first)
    expect(new Set(drawn.map((task) => task.id)).size).toBe(drawn.length)
  })

  it("prefers tasks this user has not seen", () => {
    const seen = new Map([
      ["tf0", true],
      ["tf1", true],
    ])
    const { drawn } = drawTasks("reading", readingPool, seen, first)
    const trueFalse = drawn.filter((task) => task.taskType === "true_false").map((t) => t.id)

    expect([...trueFalse].sort()).toEqual(["tf2", "tf3"])
  })

  it("falls back to unfinished tasks first once the unseen ones run out", () => {
    const seen = new Map([
      ["tf0", true],
      ["tf1", false],
      ["tf2", true],
    ])
    const { drawn, short } = drawTasks("reading", readingPool, seen, first)
    const trueFalse = drawn.filter((task) => task.taskType === "true_false").map((t) => t.id)

    expect(short).toEqual([])
    expect(trueFalse[0]).toBe("tf3")
    expect(trueFalse[1]).toBe("tf1")
  })

  it("reports the task types the bank is short of", () => {
    const thin = [...pool("true_false", 1, "tf"), ...pool("multiple_choice", 5, "mc")]
    const { short } = drawTasks("reading", thin, new Map(), first)

    expect(short).toEqual(["true_false", "short_answer"])
  })

  it("draws a full speaking set, two dialogues and five situations", () => {
    const speakingPool = [
      ...pool("monologue", 2, "mo"),
      ...pool("dialogue", 3, "di"),
      ...pool("situation", 8, "si"),
      ...pool("opinion_talk", 2, "ot"),
    ]
    const { drawn, short } = drawTasks("speaking", speakingPool, new Map(), first)

    expect(short).toEqual([])
    expect(drawn.filter((t) => t.taskType === "dialogue")).toHaveLength(2)
    expect(drawn.filter((t) => t.taskType === "situation")).toHaveLength(5)
    expect(drawn).toHaveLength(9)
  })

  it("draws nothing from an empty bank and reports every type as short", () => {
    const { drawn, short } = drawTasks("writing", [], new Map(), first)
    expect(drawn).toEqual([])
    expect(short).toEqual(["informal_message", "formal_message", "opinion_text"])
  })
})
