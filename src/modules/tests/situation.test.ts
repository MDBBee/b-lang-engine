import { describe, expect, it } from "vitest"
import { spokenPassage, withoutAnswerLeak } from "./situation.js"

describe("spokenPassage", () => {
  it("drops a speaker label from every turn", () => {
    expect(
      spokenPassage("Aino: Voinko maksaa kortilla?\nOskari: Tietysti."),
    ).toBe("Voinko maksaa kortilla?\nTietysti.")
  })

  it("drops a header label", () => {
    expect(spokenPassage("Kuulutus: Juna lähtee raiteelta neljä.")).toBe(
      "Juna lähtee raiteelta neljä.",
    )
  })

  it("keeps a colon that belongs to the sentence", () => {
    // Two words before the colon, so it is speech rather than a label.
    expect(spokenPassage("Minä sanoin: en tule.")).toBe("Minä sanoin: en tule.")
  })

  it("leaves a plain passage alone", () => {
    expect(spokenPassage("Juna lähtee raiteelta neljä.")).toBe("Juna lähtee raiteelta neljä.")
  })
})

describe("withoutAnswerLeak", () => {
  const options = ["Kaupassa.", "Koulussa.", "Kotona.", "Töissä."]

  it("keeps a line that only frames the recording", () => {
    expect(withoutAnswerLeak("Asiakkaan ja myyjän keskustelu.", options, "Kaupassa.")).toBe(
      "Asiakkaan ja myyjän keskustelu.",
    )
  })

  it("nulls a line naming the correct answer", () => {
    expect(withoutAnswerLeak("Keskustelu kaupassa.", options, "Kaupassa.")).toBeNull()
  })

  it("nulls a line naming any option, not just the right one", () => {
    expect(withoutAnswerLeak("Keskustelu koulussa.", options, "Kaupassa.")).toBeNull()
  })

  it("catches an inflected form through its stem", () => {
    expect(withoutAnswerLeak("Opettajan ja opiskelijan keskustelu.", ["Opettaja"], "Opettaja")).toBeNull()
  })

  it("ignores short function words shared by chance", () => {
    expect(withoutAnswerLeak("Kahden ystävän keskustelu.", ["Se on hyvä."], "Se on hyvä.")).toBe(
      "Kahden ystävän keskustelu.",
    )
  })

  it("returns null for a missing or blank line", () => {
    expect(withoutAnswerLeak(null, options, "Kaupassa.")).toBeNull()
    expect(withoutAnswerLeak("   ", options, "Kaupassa.")).toBeNull()
  })

  it("survives options that are not an array of strings", () => {
    expect(withoutAnswerLeak("Kuulutus asemalla.", null, "Raiteelta neljä.")).toBe(
      "Kuulutus asemalla.",
    )
  })
})
