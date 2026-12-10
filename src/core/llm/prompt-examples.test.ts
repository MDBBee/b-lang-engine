import { describe, expect, it } from "vitest"
import { getPromptBuilder, buildMixedPrompt } from "./prompts.js"
import { SUBTESTS } from "../../modules/tests/validation.js"

/**
 * Every generation prompt ends with an OUTPUT FORMAT example, and the model is told to
 * answer with nothing else. So the example has to be valid JSON: a model that copies it
 * faithfully must not produce something `JSON.parse` rejects.
 *
 * This is cheap to get wrong in a way nothing else catches. A real newline inside a JSON
 * string is legal in a TypeScript template literal and illegal in JSON, so `\n` typed
 * one backslash short reads correctly in the source and fails only after a generation
 * has been paid for — surfacing as TEST_PARSE_FAILED with no clue where it came from.
 */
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
