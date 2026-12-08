import { describe, expect, it } from "vitest"
import { parseTranslation } from "./breakdown.js"

describe("parseTranslation", () => {
  it("reads the gloss under the Translation heading", () => {
    const markdown = ["## Translation", "city, town", "", "## Meaning", "A large settlement."].join(
      "\n",
    )
    expect(parseTranslation(markdown)).toBe("city, town")
  })

  it("skips blank lines before the gloss", () => {
    expect(parseTranslation("## Translation\n\n\nhowever, nevertheless\n\n## Meaning\nx")).toBe(
      "however, nevertheless",
    )
  })

  it("strips list markers and emphasis a model may add", () => {
    expect(parseTranslation("## Translation\n- **to drive**\n\n## Meaning\nx")).toBe("to drive")
  })

  it("takes only the first line of a multi-line section", () => {
    expect(parseTranslation("## Translation\ncity, town\nalso: municipality\n## Meaning\nx")).toBe(
      "city, town",
    )
  })

  it("reads a section that ends the document", () => {
    expect(parseTranslation("## Meaning\nx\n\n## Translation\nhowever")).toBe("however")
  })

  it("returns null when there is no Translation section", () => {
    expect(parseTranslation("## Meaning\nA large settlement.\n\n## Notes\nNone.")).toBeNull()
  })

  it("returns null when the section is empty", () => {
    expect(parseTranslation("## Translation\n\n## Meaning\nx")).toBeNull()
  })

  it("clips a gloss longer than the column allows", () => {
    const parsed = parseTranslation(`## Translation\n${"a".repeat(800)}`)
    expect(parsed).toHaveLength(500)
  })
})
