import { describe, expect, it } from "vitest"
import { fullExams } from "./blueprint.js"
import { missingTasks, plannedTasks, titleKey } from "./generation.service.js"

describe("titleKey", () => {
  it("lowercases the title", () => {
    expect(titleKey("Vuokra Asunto")).toBe("vuokra asunto")
  })

  it("removes punctuation", () => {
    expect(titleKey("Asunto, koti - ja piha!")).toBe("asunto koti ja piha")
  })

  it("collapses extra spaces and trims", () => {
    expect(titleKey("  Uusi   koti  ")).toBe("uusi koti")
  })

  it("keeps Finnish letters and digits", () => {
    expect(titleKey("Linja 7 Hämeentiellä")).toBe("linja 7 hämeentiellä")
  })

  it("matches two titles that differ only in punctuation and case", () => {
    expect(titleKey("Töissä kaupungilla")).toBe(titleKey("TÖISSÄ, KAUPUNGILLA."))
  })
})

describe("fullExams", () => {
  it("counts only exams that every task type can fill", () => {
    const counts: Record<string, number> = { true_false: 20, multiple_choice: 30, short_answer: 8 }
    expect(fullExams("reading", (taskType) => counts[taskType] ?? 0)).toBe(2)
  })

  it("counts nothing when a task type is missing", () => {
    expect(fullExams("writing", (taskType) => (taskType === "opinion_text" ? 0 : 5))).toBe(0)
  })
})

describe("plannedTasks", () => {
  const planned = plannedTasks("basic")
  const typesOf = (part: string) =>
    planned.filter((task) => task.part === part).map((task) => task.taskType)

  it("plans one full exam in the official part order", () => {
    expect(planned).toHaveLength(28)
    expect([...new Set(planned.map((task) => task.part))]).toEqual([
      "listening",
      "speaking",
      "reading",
      "writing",
    ])
  })

  it("plans every part exactly as the blueprint asks", () => {
    expect(typesOf("listening")).toHaveLength(8)
    expect(typesOf("speaking")).toHaveLength(9)
    expect(typesOf("reading").filter((type) => type === "true_false")).toHaveLength(2)
    expect(typesOf("reading").filter((type) => type === "multiple_choice")).toHaveLength(3)
    expect(typesOf("reading").filter((type) => type === "short_answer")).toHaveLength(3)
    expect(typesOf("writing")).toEqual(["informal_message", "formal_message", "opinion_text"])
  })

  it("shares the tasks between both CEFR tags of the level", () => {
    expect(planned.filter((task) => task.cefr === "A1")).toHaveLength(14)
    expect(planned.filter((task) => task.cefr === "A2")).toHaveLength(14)
  })
})

describe("missingTasks", () => {
  const bank = (available: number, needed = 2) => [
    { part: "reading" as const, tasks: [{ taskType: "true_false" as const, needed, available }] },
    {
      part: "writing" as const,
      tasks: [{ taskType: "opinion_text" as const, needed: 1, available: 1 }],
    },
  ]

  it("plans only what the open set lacks", () => {
    const missing = missingTasks("basic", bank(1))
    expect(missing).toHaveLength(1)
    expect(missing[0]).toMatchObject({ part: "reading", taskType: "true_false" })
  })

  it("plans nothing when the set is full", () => {
    expect(missingTasks("basic", bank(2))).toEqual([])
  })

  it("fills every task type up to the set already started", () => {
    expect(missingTasks("basic", bank(3)).map((task) => task.taskType)).toEqual([
      "true_false",
      "opinion_text",
    ])
  })
})
