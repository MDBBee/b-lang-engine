import { describe, expect, it } from "vitest"
import { buildYkiPrompt } from "./prompts.js"
import { itemCountsFor } from "./content.js"
import { YKI_PARTS, taskTypesFor, type YkiPart } from "./blueprint.js"

function prompt(part: YkiPart, taskType: Parameters<typeof itemCountsFor>[1]) {
  return buildYkiPrompt({
    level: "intermediate",
    cefr: "B1",
    part,
    taskType,
    topic: "housing",
    avoidTitles: [],
  })
}

describe("buildYkiPrompt item counts", () => {
  it("asks reading for the counts the reading schema allows", () => {
    expect(prompt("reading", "true_false").system).toContain("Write 5 to 6 statements.")
    expect(prompt("reading", "multiple_choice").system).toContain("Write 4 to 5 questions.")
    expect(prompt("reading", "short_answer").system).toContain("Write 2 to 4 questions.")
  })

  it("asks listening for the smaller counts, per segment", () => {
    expect(prompt("listening", "true_false").system).toContain(
      "Write 1 to 3 statements for each segment.",
    )
    expect(prompt("listening", "multiple_choice").system).toContain(
      "Write 1 to 2 questions for each segment.",
    )
    expect(prompt("listening", "short_answer").system).toContain(
      "Write 1 to 2 questions for each segment.",
    )
  })

  it("never asks listening for a reading-sized count", () => {
    expect(prompt("listening", "true_false").system).not.toContain("5 to 6")
    expect(prompt("listening", "multiple_choice").system).not.toContain("4 to 5")
  })

  it("names the topic and the CEFR level in the user message", () => {
    const built = prompt("reading", "true_false")
    expect(built.user).toContain("housing")
    expect(built.user).toContain("B1")
  })

  it("lists the titles to avoid when there are any", () => {
    const built = buildYkiPrompt({
      level: "intermediate",
      cefr: "B1",
      part: "reading",
      taskType: "true_false",
      topic: "work",
      avoidTitles: ["Vuokra-asunto", "Uusi koti"],
    })
    expect(built.user).toContain("Vuokra-asunto")
    expect(built.user).toContain("Uusi koti")
  })

  it("builds a prompt for every part and task type of the blueprint", () => {
    for (const part of YKI_PARTS) {
      for (const taskType of taskTypesFor(part)) {
        expect(
          buildYkiPrompt({
            level: "intermediate",
            cefr: "B1",
            part,
            taskType,
            topic: "media",
            avoidTitles: [],
          }).system.length,
        ).toBeGreaterThan(0)
      }
    }
  })
})
