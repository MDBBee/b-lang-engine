import { describe, expect, it } from "vitest"
import { spokenTexts } from "./audio.service.js"

describe("spokenTexts", () => {
  it("lists one listening clip per segment, in order", () => {
    expect(
      spokenTexts("listening", "true_false", {
        situation: "Kuulutus rautatieasemalla.",
        segments: [
          { passage: "Eka.", answerSeconds: 20, items: [] },
          { passage: "Toka.", answerSeconds: 20, items: [] },
          { passage: "Kolmas.", answerSeconds: 20, items: [] },
        ],
      }),
    ).toEqual(["Eka.", "Toka.", "Kolmas."])
  })

  it("never reads the listening situation aloud", () => {
    expect(
      spokenTexts("listening", "true_false", {
        situation: "Kuulutus rautatieasemalla.",
        segments: [{ passage: "Eka.", answerSeconds: 20, items: [] }],
      }),
    ).not.toContain("Kuulutus rautatieasemalla.")
  })

  it("lists each dialogue partner line and then the closing line", () => {
    expect(
      spokenTexts("speaking", "dialogue", {
        title: "Apteekissa",
        scene: "Olet apteekissa.",
        partner: "Aino",
        turns: [
          { partnerLine: "Aino: Hei.", instruction: "Tervehdi.", speakSeconds: 15 },
          { partnerLine: "Aino: Mikä on?", instruction: "Kerro.", speakSeconds: 15 },
        ],
        closingLine: "Aino: Kiitos.",
      }),
    ).toEqual(["Aino: Hei.", "Aino: Mikä on?", "Aino: Kiitos."])
  })

  it("never speaks the dialogue instructions", () => {
    const texts = spokenTexts("speaking", "dialogue", {
      turns: [{ partnerLine: "Aino: Hei.", instruction: "Tervehdi.", speakSeconds: 15 }],
      closingLine: "Aino: Kiitos.",
    })
    expect(texts).not.toContain("Tervehdi.")
  })

  it("has nothing to speak for reading, writing and the other speaking types", () => {
    expect(spokenTexts("reading", "true_false", { passage: "x", items: [] })).toEqual([])
    expect(spokenTexts("writing", "informal_message", { prompt: "x", points: [] })).toEqual([])
    expect(spokenTexts("speaking", "situation", { prompt: "x", speakSeconds: 25 })).toEqual([])
    expect(spokenTexts("speaking", "monologue", { topic: "x", questions: [] })).toEqual([])
  })
})
