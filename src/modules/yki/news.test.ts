import { describe, expect, it } from "vitest"
import {
  daysPerYear,
  mainText,
  newsChanges,
  ungrounded,
  upcomingDays,
  type YkiNews,
} from "./news.js"

const TODAY = "2027-01-20"

const SOURCE = [
  "Perustason tutkinto maksaa 165 euroa. Keskitason tutkinto maksaa 190 euroa.",
  "Ylimmän tason tutkinto maksaa 216 euroa. 43 euroa. 84 euroa. 70 euroa.",
  "Tutkintopäivä: 16.1.2027 Ilmoittautumisaika: 4.-7.1.2027",
  "Tutkintopäivä: 13.2.2027 Ilmoittautumisaika: 18.-28.1.2027 Espoo Helsinki",
].join(" ")

function news(overrides: Partial<YkiNews> = {}): YkiNews {
  return {
    examFees: { basic: 165, intermediate: 190, advanced: 216 },
    partFees: { listening: 43, speaking: 84, reading: 43, writing: 70 },
    testDays: [
      {
        date: "2027-01-16",
        registrationStart: "2027-01-04",
        registrationEnd: "2027-01-07",
        levels: ["intermediate", "advanced"],
        parts: ["listening", "speaking", "reading", "writing"],
      },
      {
        date: "2027-02-13",
        registrationStart: "2027-01-18",
        registrationEnd: "2027-01-28",
        levels: ["basic", "intermediate"],
        parts: ["listening", "speaking", "reading", "writing"],
      },
    ],
    cities: ["Espoo", "Helsinki"],
    notices: [],
    ...overrides,
  }
}

describe("mainText", () => {
  it("keeps the main text alone", () => {
    const html = "<nav>x</nav><main><script>bad()</script><p>Hinta&nbsp;165 <b>euroa</b></p></main>"
    expect(mainText(html)).toBe("Hinta 165 euroa")
  })

  it("is empty without a main element", () => {
    expect(mainText("<p>Hei</p>")).toBe("")
  })
})

describe("ungrounded", () => {
  it("accepts facts the pages contain", () => {
    expect(ungrounded(news(), SOURCE)).toEqual([])
  })

  it("refuses a fee, a date and a city the pages do not contain", () => {
    const [first] = news().testDays
    const invented = news({
      examFees: { basic: 65, intermediate: 190, advanced: 216 },
      testDays: [{ ...first!, date: "2027-01-06" }],
      cities: ["Tampere"],
    })
    expect(ungrounded(invented, SOURCE)).toEqual(["65 euros", "2027-01-06", "Tampere"])
  })

  it("refuses an empty answer", () => {
    expect(ungrounded(news({ testDays: [], cities: [] }), SOURCE)).toHaveLength(2)
  })
})

describe("newsChanges", () => {
  it("reports nothing on a first check or when the facts are the same", () => {
    expect(newsChanges(null, news(), TODAY)).toEqual([])
    expect(newsChanges(news(), news(), TODAY)).toEqual([])
  })

  it("reports a new fee in both languages", () => {
    const after = news({ examFees: { basic: 170, intermediate: 190, advanced: 216 } })
    expect(newsChanges(news(), after, TODAY)).toEqual([
      { fi: "Perustaso: hinta 165 € → 170 €", en: "Basic level: fee €165 → €170" },
    ])
  })

  it("ignores a removed day that has passed and reports one still to come", () => {
    const [past, future] = news().testDays
    expect(newsChanges(news(), news({ testDays: [future!] }), TODAY)).toEqual([])
    expect(newsChanges(news(), news({ testDays: [past!] }), TODAY)).toHaveLength(1)
  })
})

describe("test days", () => {
  it("drops past days and says whether registration is open", () => {
    expect(upcomingDays(news(), TODAY).map((day) => [day.date, day.registration])).toEqual([
      ["2027-02-13", "open"],
    ])
    expect(upcomingDays(news(), "2027-01-10").map((day) => day.registration)).toEqual([
      "closed",
      "upcoming",
    ])
  })

  it("counts the published days of each year", () => {
    expect(daysPerYear(news())).toEqual([{ year: "2027", count: 2 }])
  })
})
