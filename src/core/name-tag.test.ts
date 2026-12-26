import { describe, expect, it } from "vitest"
import { nameTag } from "./name-tag.js"

describe("nameTag", () => {
  it("is always four characters", () => {
    for (let i = 0; i < 200; i += 1) expect(nameTag()).toHaveLength(4)
  })

  it("never uses a character that can be misread", () => {
    const tags = Array.from({ length: 500 }, () => nameTag()).join("")
    expect(tags).not.toMatch(/[ILOU]/)
  })

  it("stays inside the Crockford alphabet", () => {
    for (let i = 0; i < 200; i += 1) {
      expect(nameTag()).toMatch(/^[0-9ABCDEFGHJKMNPQRSTVWXYZ]{4}$/)
    }
  })

  it("does not repeat itself over a realistic number of sets", () => {
    const tags = new Set(Array.from({ length: 50 }, () => nameTag()))
    expect(tags.size).toBeGreaterThan(45)
  })
})
