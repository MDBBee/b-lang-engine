import { describe, expect, it } from "vitest"
import { getPromptBuilder, buildMixedPrompt } from "./test-prompts.js"
import { SUBTESTS } from "../../modules/tests/validation.js"

function outputExample(prompt: string): string {
  const marker = "OUTPUT FORMAT:"
  const index = prompt.indexOf(marker)
  expect(index).toBeGreaterThan(-1)
  return prompt.slice(index + marker.length).trim()
}

describe("prompt OUTPUT FORMAT examples", () => {
  for (const skill of SUBTESTS) {
    it(`gives ${skill} a parseable example`, () => {
      const example = outputExample(getPromptBuilder(skill)("CONTENT", "normal", 2))
      const parsed = JSON.parse(example) as unknown[]
      expect(Array.isArray(parsed)).toBe(true)
      expect(parsed.length).toBeGreaterThan(0)
    })
  }

  it("gives the mixed prompt a parseable example", () => {
    const parsed = JSON.parse(outputExample(buildMixedPrompt("CONTENT", "normal", 5))) as unknown[]
    expect(Array.isArray(parsed)).toBe(true)
  })
})
