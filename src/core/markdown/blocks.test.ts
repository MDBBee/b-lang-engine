import { describe, expect, it } from "vitest"
import { splitMarkdownBlocks } from "./blocks.js"

/**
 * The splitter decides what a stored translation pair describes, and the view holds a copy
 * of the same rule. Drift is silent — the English simply sits under the wrong Finnish — so
 * the cases that must and must not split are pinned here.
 */
describe("splitMarkdownBlocks", () => {
  it("gives each dialogue turn its own block", () => {
    const dialogue = [
      "**Sam:** Hei, miten ostan lipun?",
      "**Aino:** Voit ostaa sen automaatista.",
      "**Sam:** Kiitos!",
    ].join("\n")
    expect(splitMarkdownBlocks(dialogue)).toEqual([
      "**Sam:** Hei, miten ostan lipun?",
      "**Aino:** Voit ostaa sen automaatista.",
      "**Sam:** Kiitos!",
    ])
  })

  it("keeps a blank-line separated dialogue one turn per block too", () => {
    const spaced = "**Sam:** Hei.\n\n**Aino:** Moi."
    expect(splitMarkdownBlocks(spaced)).toEqual(["**Sam:** Hei.", "**Aino:** Moi."])
  })

  it("attaches a stage direction to the turn above it", () => {
    const withDirection = "**Sam:** Hei.\n(Aino astuu sisään.)\n**Aino:** Moi."
    expect(splitMarkdownBlocks(withDirection)).toEqual([
      "**Sam:** Hei.\n(Aino astuu sisään.)",
      "**Aino:** Moi.",
    ])
  })

  it("does not split an answer list, whose labels are numbers", () => {
    const answers = "**1:** oikein\n**2:** väärin\n**3:** oikein"
    expect(splitMarkdownBlocks(answers)).toEqual([answers])
  })

  it("does not split a paragraph that merely opens with a bold term", () => {
    const paragraph = "**Nominatiivi:** the basic form.\nIt is the form a dictionary lists."
    expect(splitMarkdownBlocks(paragraph)).toEqual([paragraph])
  })

  it("keeps a vocabulary table whole", () => {
    const table = "| Suomi | English | Huom. |\n| --- | --- | --- |\n| lippu | ticket | yleinen |"
    expect(splitMarkdownBlocks(table)).toEqual([table])
  })

  it("does not split an indented bold label out of its list item", () => {
    const list = "- kohta yksi\n  **Sam:** sisennetty rivi\n- kohta kaksi"
    expect(splitMarkdownBlocks(list)).toEqual([list])
  })

  it("leaves a fenced block alone, blank lines and speaker lines included", () => {
    const fenced = "```\n**Sam:** inside a fence\n\nstill inside\n```"
    expect(splitMarkdownBlocks(fenced)).toEqual([fenced])
  })

  it("still splits on blank lines and drops the empties", () => {
    expect(splitMarkdownBlocks("# Otsikko\n\n\nKappale.\n\n")).toEqual(["# Otsikko", "Kappale."])
  })
})
