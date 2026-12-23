import { describe, expect, it } from "vitest"
import { audioFormat, spoken } from "./service.js"
import { transcribeQuerySchema } from "./validation.js"

describe("audioFormat", () => {
  it("maps what iOS WebKit records", () => {
    expect(audioFormat("audio/mp4")).toBe("m4a")
    expect(audioFormat("audio/mp4;codecs=mp4a.40.2")).toBe("m4a")
  })

  it("maps what Chrome and Firefox record", () => {
    expect(audioFormat("audio/webm;codecs=opus")).toBe("webm")
    expect(audioFormat("audio/ogg; codecs=opus")).toBe("ogg")
  })

  it("ignores case and surrounding space", () => {
    expect(audioFormat(" AUDIO/WAV ")).toBe("wav")
  })

  it("refuses anything that is not audio it can name", () => {
    expect(audioFormat("text/plain")).toBeNull()
    expect(audioFormat("")).toBeNull()
  })
})

describe("spoken", () => {
  it("drops the speaker tag the model prefixes", () => {
    expect(spoken("<|speaker:0|> Hyvää päivää.")).toBe("Hyvää päivää.")
  })

  it("drops a tag that appears mid-transcript", () => {
    expect(spoken("Moi. <|speaker:1|> Terve.")).toBe("Moi. Terve.")
  })

  it("leaves ordinary text alone", () => {
    expect(spoken("  Minä asun Helsingissä.  ")).toBe("Minä asun Helsingissä.")
  })
})

describe("transcribeQuerySchema", () => {
  // `auto` asked the bundled Whisper model to detect the language. Both went on
  // 2026-12-23, so it is now an ordinary invalid code rather than a special one.
  it("refuses auto, which is no longer a language the app can be asked for", () => {
    expect(() => transcribeQuerySchema.parse({ lang: "auto" })).toThrow()
  })

  it("defaults to Finnish when nothing is asked for", () => {
    expect(transcribeQuerySchema.parse({}).lang).toBe("fi")
  })

  it("refuses a code that is neither two letters nor auto", () => {
    // `au` is what slicing "auto" to two characters produces, and it parses — which is why
    // `transcribeRecording` sends the word whole. A nonsense code must still be refused.
    expect(() => transcribeQuerySchema.parse({ lang: "automatic" })).toThrow()
  })
})
