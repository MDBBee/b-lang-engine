import { describe, expect, it } from "vitest"
import { assignVoices, speakerTurns } from "./turns.js"

describe("speakerTurns", () => {
  it("splits a dialogue into labelled turns", () => {
    expect(speakerTurns("Aino: Voinko maksaa kortilla?\nOskari: Tietysti.")).toEqual([
      { speaker: "Aino", text: "Voinko maksaa kortilla?" },
      { speaker: "Oskari", text: "Tietysti." },
    ])
  })

  it("treats an unlabelled announcement as one turn", () => {
    expect(speakerTurns("Juna lähtee raiteelta neljä.")).toEqual([
      { speaker: null, text: "Juna lähtee raiteelta neljä." },
    ])
  })

  it("strips a header label", () => {
    expect(speakerTurns("Kuulutus: Juna on myöhässä.")).toEqual([
      { speaker: "Kuulutus", text: "Juna on myöhässä." },
    ])
  })

  it("joins a wrapped line onto the turn above", () => {
    expect(speakerTurns("Aino: Haluan ostaa\ntakin ja hatun.")).toEqual([
      { speaker: "Aino", text: "Haluan ostaa takin ja hatun." },
    ])
  })

  it("keeps a colon that belongs to the sentence", () => {
    expect(speakerTurns("Minä sanoin: en tule.")).toEqual([
      { speaker: null, text: "Minä sanoin: en tule." },
    ])
  })

  it("drops blank lines and empty turns", () => {
    expect(speakerTurns("Aino: Hei.\n\nOskari:\nOskari: Moi.")).toEqual([
      { speaker: "Aino", text: "Hei." },
      { speaker: "Oskari", text: "Moi." },
    ])
  })
})

describe("assignVoices", () => {
  const voices = ["voice-one", "voice-two"]

  it("gives each speaker its own voice, stable across turns", () => {
    const turns = speakerTurns("Aino: Hei.\nOskari: Moi.\nAino: Kiitos.")
    expect(assignVoices(turns, voices).map((turn) => turn.voice)).toEqual([
      "voice-one",
      "voice-two",
      "voice-one",
    ])
  })

  it("uses the first voice for an unlabelled passage", () => {
    expect(assignVoices(speakerTurns("Juna lähtee."), voices)[0].voice).toBe("voice-one")
  })

  it("cycles a third speaker back to the first voice", () => {
    const turns = speakerTurns("Aino: a.\nOskari: b.\nVirpi: c.")
    expect(assignVoices(turns, voices).map((turn) => turn.voice)).toEqual([
      "voice-one",
      "voice-two",
      "voice-one",
    ])
  })

  it("uses the one configured voice for everybody", () => {
    const turns = speakerTurns("Aino: a.\nOskari: b.")
    expect(assignVoices(turns, ["only"]).map((turn) => turn.voice)).toEqual(["only", "only"])
  })

  it("reports no voice when none is configured", () => {
    const turns = speakerTurns("Aino: a.")
    expect(assignVoices(turns, []).map((turn) => turn.voice)).toEqual([null])
  })

  it("ignores a blank voice id", () => {
    const turns = speakerTurns("Aino: a.\nOskari: b.")
    expect(assignVoices(turns, ["", "set"]).map((turn) => turn.voice)).toEqual(["set", "set"])
  })
})
