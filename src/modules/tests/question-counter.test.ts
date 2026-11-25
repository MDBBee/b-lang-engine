import { describe, expect, it } from "vitest"
import { QuestionCounter } from "./question-counter.js"

describe("QuestionCounter", () => {
  it("counts nothing until the first object closes", () => {
    const counter = new QuestionCounter()
    expect(counter.push('[{"question": "Mit')).toBe(0)
    expect(counter.push('ä kuuluu?"')).toBe(0)
    expect(counter.push("}")).toBe(1)
  })

  it("counts one per array element, however the chunks fall", () => {
    const counter = new QuestionCounter()
    const json = '[{"q":"a"},{"q":"b"},{"q":"c"}]'
    for (const char of json) counter.push(char)
    expect(counter.count).toBe(3)
  })

  it("ignores braces nested inside an object", () => {
    const counter = new QuestionCounter()
    counter.push('[{"q":"a","options":{"x":1,"y":2}},{"q":"b"}]')
    expect(counter.count).toBe(2)
  })

  it("ignores braces that appear inside a string", () => {
    const counter = new QuestionCounter()
    counter.push('[{"q":"use {curly} braces"},{"q":"and } alone"}]')
    expect(counter.count).toBe(2)
  })

  it("is not fooled by an escaped quote before a brace", () => {
    const counter = new QuestionCounter()
    counter.push('[{"q":"say \\"hei\\" {now}"}]')
    expect(counter.count).toBe(1)
  })

  it("survives a chunk boundary in the middle of an escape", () => {
    const counter = new QuestionCounter()
    counter.push('[{"q":"say \\')
    counter.push('"hei\\" {x}"}]')
    expect(counter.count).toBe(1)
  })
})
