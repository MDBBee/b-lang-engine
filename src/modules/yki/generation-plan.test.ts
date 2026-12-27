import { describe, expect, it } from "vitest"
import { plannedTaskTotal, plannedTasks, titleKey } from "./generation.service.js"
import type { GenerateTasksInput } from "./generation.service.js"

const base: GenerateTasksInput = {
  level: "intermediate",
  part: "reading",
  taskType: "true_false",
  cefr: "B1",
  count: 1,
  model: "some/model",
}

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

describe("plannedTaskTotal", () => {
  it("is the count itself for a single task type", () => {
    expect(plannedTaskTotal({ ...base, count: 7 })).toBe(7)
  })

  it("is one full blueprint set per count for all", () => {
    expect(plannedTaskTotal({ ...base, taskType: "all", count: 1 })).toBe(8)
    expect(plannedTaskTotal({ ...base, taskType: "all", count: 3 })).toBe(24)
  })

  it("counts a full speaking set as 9 tasks", () => {
    expect(plannedTaskTotal({ ...base, part: "speaking", taskType: "all", count: 2 })).toBe(18)
  })

  it("counts a full writing set as 3 tasks", () => {
    expect(plannedTaskTotal({ ...base, part: "writing", taskType: "all", count: 1 })).toBe(3)
  })

  it("plans the blueprint's task types in order", () => {
    expect(
      plannedTasks({ ...base, part: "writing", taskType: "all", count: 1 }).map((t) => t.taskType),
    ).toEqual(["informal_message", "formal_message", "opinion_text"])
  })

  it("repeats each task type as many times as the blueprint asks", () => {
    const types = plannedTasks({ ...base, taskType: "all", count: 1 }).map((t) => t.taskType)
    expect(types.filter((t) => t === "true_false")).toHaveLength(2)
    expect(types.filter((t) => t === "multiple_choice")).toHaveLength(3)
    expect(types.filter((t) => t === "short_answer")).toHaveLength(3)
  })
})
