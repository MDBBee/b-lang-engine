import { describe, expect, it } from "vitest"
import {
  allocateByWeights,
  allocateSectionCounts,
  countPlannedQuestions,
  resolveSectionCounts,
} from "./services/allocation.service.js"
import {
  markUnfinishedAsSkipped,
  progressCounts,
  type TaxiExamTaskStatus,
} from "./services/progress.service.js"
import {
  resolveSources,
  searchPassages,
  verifyEvidence,
  normalizeForEvidence,
  passagesOf,
  type TaxiExamCorpusSource,
} from "./services/knowledge-base.service.js"
import { TAXI_EXAM_SECTIONS, type TaxiExamQuestion } from "./questions.js"
import { mergeQuestionEdit } from "./services/bank.service.js"
import { stemKey } from "./services/question-uniqueness.service.js"
import { questionTail, tailKey } from "./services/question-tail.service.js"

const kb = { searchPassages, resolveSources, verifyEvidence }

function corpusSource(overrides: Partial<TaxiExamCorpusSource> = {}): TaxiExamCorpusSource {
  return {
    path: "laki_320-2017/151.md",
    type: "law",
    title: "Taksiliikennettä koskevat velvollisuudet",
    url: "https://example.invalid/320",
    versionDate: "2026-06-26",
    lastAmendments: null,
    effectiveFrom: null,
    basicLevelOnly: false,
    text: "",
    ...overrides,
  }
}

describe("allocation", () => {
  it("splits a total across the official exam weights without losing a question", () => {
    const counts = resolveSectionCounts(60)
    expect(Object.values(counts)).toEqual([15, 15, 10, 10, 10])
    expect(countPlannedQuestions(counts)).toBe(60)
  })

  it("always adds up to the total, even when the split is uneven", () => {
    for (const total of [1, 7, 13, 29, 60]) {
      const counts = allocateByWeights(
        total,
        TAXI_EXAM_SECTIONS.map((section) => section.examQuestions),
      )
      expect(counts.reduce((sum, count) => sum + count, 0)).toBe(total)
    }
  })

  it("treats 'all' as N per section, not N in total", () => {
    const counts = allocateSectionCounts(3, "all")
    expect(countPlannedQuestions(counts)).toBe(3 * TAXI_EXAM_SECTIONS.length)
  })

  it("puts every question in one section when one is chosen", () => {
    const counts = allocateSectionCounts(4, "customer-service")
    expect(counts["customer-service"]).toBe(4)
    expect(countPlannedQuestions(counts)).toBe(4)
  })
})

describe("progress accounting", () => {
  const tasks = (...states: TaxiExamTaskStatus["state"][]): TaxiExamTaskStatus[] =>
    states.map((state, index) => ({ index: index + 1, section: "Section", state }))

  it("counts done as succeeded plus failed plus skipped", () => {
    const counts = progressCounts(tasks("succeeded", "succeeded", "failed", "skipped", "pending"))
    expect(counts).toMatchObject({ total: 5, succeeded: 2, failed: 1, skipped: 1, done: 4 })
  })

  it("reaches the total once unfinished tasks are skipped", () => {
    const list = tasks("succeeded", "generating", "pending", "retrying")
    expect(markUnfinishedAsSkipped(list)).toBe(3)
    const counts = progressCounts(list)
    expect(counts.done).toBe(counts.total)
    expect(counts).toMatchObject({ succeeded: 1, failed: 0, skipped: 3 })
  })

  it("leaves a finished run untouched", () => {
    const list = tasks("succeeded", "failed")
    expect(markUnfinishedAsSkipped(list)).toBe(0)
    expect(progressCounts(list).done).toBe(2)
  })
})

describe("passage splitting", () => {
  it("treats each momentti as its own passage", () => {
    expect(passagesOf("ensimmäinen momentti\n1) kohta\n\ntoinen momentti")).toEqual([
      "ensimmäinen momentti\n1) kohta",
      "toinen momentti",
    ])
  })

  it("chunks an over-long passage instead of truncating it", () => {
    const long = "a".repeat(2600)
    const parts = passagesOf(long)
    expect(parts.length).toBeGreaterThan(1)
    expect(parts.join("")).toHaveLength(2600)
  })
})

describe("normalizeForEvidence", () => {
  it("strips framing phrases, soft hyphens and line-break hyphenation", () => {
    expect(normalizeForEvidence("Lain mukaan kuljettajan on avustettava")).not.toContain(
      "lain mukaan",
    )
    expect(normalizeForEvidence("vähin-\ntään")).toBe("vähintään")
    expect(normalizeForEvidence("ava­tava")).toBe("avatava")
  })
})

describe("retrieval", () => {
  const sources = [
    corpusSource({
      path: "a.md",
      text: "Kuljettajan on varmistettava matkustajan turvallinen ajoneuvoon tulo.\n\nMuu teksti ilman osumia.",
    }),
    corpusSource({ path: "b.md", title: "Toinen", text: "Taksamittari kerää matkan hintatiedot." }),
  ]

  it("matches inflected Finnish on a stem rather than an exact substring", () => {
    const passages = kb.searchPassages(sources, ["kuljettaja", "matkustaja"])
    expect(passages.length).toBeGreaterThan(0)
    expect(passages[0].text).toContain("Kuljettajan")
  })

  it("ranks the passage with more matching terms first", () => {
    const passages = kb.searchPassages(sources, ["kuljettaja", "matkustaja", "taksamittari"])
    expect(passages[0].text).toContain("Kuljettajan")
  })

  it("returns nothing rather than arbitrary passages when no term matches", () => {
    expect(kb.searchPassages(sources, ["hevonen", "avaruusalus"])).toEqual([])
  })
})

describe("resolveSources and needsReview", () => {
  const sources = [
    corpusSource({ text: "Kuljettaja varmistaa matkustajan turvallisen ajoneuvoon tulon." }),
  ]
  const reference = {
    type: "corpus" as const,
    sourceType: "law" as const,
    path: "laki_320-2017/151.md",
    title: "Taksiliikennettä koskevat velvollisuudet",
    url: null,
    quote: "Kuljettaja varmistaa matkustajan turvallisen ajoneuvoon tulon.",
    versionDate: "2026-06-26",
    effectiveFrom: null,
  }

  it("does not flag review just because a section-level date is unknown", async () => {
    const withUnknownDate = [
      corpusSource({ effectiveFrom: "unknown (section-level)", text: "teksti" }),
    ]
    const resolved = await kb.resolveSources([reference], withUnknownDate, "customer-service")
    expect(resolved.sources[0].type).toBe("corpus")
    expect(resolved.needsReview).toBe(false)
  })

  it("flags review for supporting material that is not law", async () => {
    const supporting = [corpusSource({ type: "supporting_not_law", text: "muistio" })]
    const resolved = await kb.resolveSources([reference], supporting, "customer-service")
    expect(resolved.needsReview).toBe(true)
  })

  it("flags review and drops the path when the cited file is not an allowed source", async () => {
    const resolved = await kb.resolveSources(
      [{ ...reference, path: "made/up.md" }],
      sources,
      "customer-service",
    )
    expect(resolved.sources[0].type).toBe("general_knowledge")
    expect(resolved.sources[0].path).toBeNull()
    expect(resolved.needsReview).toBe(true)
  })

  it("flags review for a general-knowledge citation", async () => {
    const resolved = await kb.resolveSources(
      [{ ...reference, type: "general_knowledge", sourceType: "general_knowledge", path: null }],
      sources,
      "customer-service",
    )
    expect(resolved.needsReview).toBe(true)
  })
})

describe("verifyEvidence", () => {
  // Reads the real corpus, so it also proves the corpus is still parseable.
  const path = "laki_320-2017/151.md"

  it("accepts a verbatim quote", async () => {
    const match = await kb.verifyEvidence(
      path,
      "kuljettaja varmistaa matkustajan turvallisen ajoneuvoon tulon ja siitä poistumisen ja tarjoaa hänelle hänen tarvitsemaansa apua",
    )
    expect(match.method).toBe("lexical")
    expect(match.score).toBeGreaterThanOrEqual(0.6)
  })

  it("accepts a faithful paraphrase that adds a framing phrase", async () => {
    const match = await kb.verifyEvidence(
      path,
      "Lain mukaan kuljettajan on varmistettava matkustajan turvallinen ajoneuvoon tulo ja siitä poistuminen sekä tarjottava hänelle tarvittavaa apua.",
    )
    expect(match.score).toBeGreaterThanOrEqual(0.6)
  })

  it("accepts an inflected paraphrase", async () => {
    const match = await kb.verifyEvidence(
      path,
      "Kuljettajalla on oltava riittävä vuorovaikutustaito ja kielitaito sekä pääasiallisen toiminta-alueen paikallistuntemusta.",
    )
    expect(match.score).toBeGreaterThanOrEqual(0.6)
  })

  // The semantic pass is skipped so the suite stays offline and deterministic.
  // Its threshold was validated against live embeddings: a faithful paraphrase
  // scored 0.9+ lexically, while this unrelated claim scored 0.375 lexically and
  // 0.589 semantically, both below their thresholds.
  it("rejects an unrelated claim", async () => {
    await expect(
      kb.verifyEvidence(
        path,
        "Taksinkuljettajan on punnittava jokainen matkustaja ja ilmoitettava paino verohallinnolle kuukausittain.",
        { semantic: false },
      ),
    ).rejects.toThrow(/not supported by any passage/)
  })

  it("rejects a citation to a file outside the corpus", async () => {
    await expect(
      kb.verifyEvidence("made/up.md", "mitä tahansa", { semantic: false }),
    ).rejects.toThrow(/not in the knowledge base/)
  })
})

describe("bank question edits", () => {
  function storedQuestion(): TaxiExamQuestion {
    return {
      id: "11111111-1111-4111-8111-111111111111",
      topic: "customer-service",
      learningObjective: "Tunnistaa asiakaspalvelun perusvelvollisuudet",
      finnish: "Mitä kuljettajan on tehtävä ennen matkan alkua?",
      translation: {
        literal: "What of-the-driver is to-be-done before of-the-journey start?",
        logical: "What must the driver do before the trip starts?",
      },
      options: [
        {
          id: "A",
          finnish: "Ilmoittaa hinta-arvio",
          rationale: "Oikein.",
          translation: { literal: "To-state price-estimate", logical: "State a price estimate" },
        },
        {
          id: "B",
          finnish: "Pestä auto",
          rationale: "Väärin.",
          translation: { literal: "To-wash car", logical: "Wash the car" },
        },
        {
          id: "C",
          finnish: "Soittaa verohallintoon",
          rationale: "Väärin.",
          translation: { literal: "To-call to-the-tax-office", logical: "Call the tax office" },
        },
        {
          id: "D",
          finnish: "Punnita matkustaja",
          rationale: "Väärin.",
          translation: { literal: "To-weigh passenger", logical: "Weigh the passenger" },
        },
      ],
      correctOption: "A",
      sourceTitle: "Taksiliikennettä koskevat velvollisuudet",
      sourceUrl: "https://example.invalid/320",
      sources: [],
      needsReview: false,
    }
  }

  function expectHelpDropped(merged: TaxiExamQuestion) {
    expect(merged.translation).toBeUndefined()
    for (const option of merged.options) {
      expect(option.translation).toBeUndefined()
    }
  }

  it("drops all English help when the Finnish stem is reworded", () => {
    const merged = mergeQuestionEdit(storedQuestion(), {
      finnish: "Mitä kuljettajan on kerrottava ennen matkaa?",
    })
    expect(merged.finnish).toBe("Mitä kuljettajan on kerrottava ennen matkaa?")
    expectHelpDropped(merged)
  })

  it("drops all English help when an option's text changes", () => {
    const stored = storedQuestion()
    const merged = mergeQuestionEdit(stored, {
      options: [
        { id: "A", finnish: "Antaa hinta-arvio matkasta", rationale: "Oikein." },
        { id: "B", finnish: stored.options[1].finnish, rationale: "Väärin." },
        { id: "C", finnish: stored.options[2].finnish, rationale: "Väärin." },
        { id: "D", finnish: stored.options[3].finnish, rationale: "Väärin." },
      ],
    })
    expect(merged.options[0].finnish).toBe("Antaa hinta-arvio matkasta")
    expectHelpDropped(merged)
  })

  it("drops all English help when the correct option changes", () => {
    const merged = mergeQuestionEdit(storedQuestion(), { correctOption: "B" })
    expect(merged.correctOption).toBe("B")
    expectHelpDropped(merged)
  })

  it("drops all English help when the learning objective changes", () => {
    const merged = mergeQuestionEdit(storedQuestion(), { learningObjective: "Uusi tavoite" })
    expect(merged.learningObjective).toBe("Uusi tavoite")
    expectHelpDropped(merged)
  })

  it("keeps the English help when only a Finnish rationale changes", () => {
    const stored = storedQuestion()
    const merged = mergeQuestionEdit(stored, {
      options: [
        { id: "A", finnish: stored.options[0].finnish, rationale: "Uusi perustelu." },
        { id: "B", finnish: stored.options[1].finnish, rationale: "Väärin." },
        { id: "C", finnish: stored.options[2].finnish, rationale: "Väärin." },
        { id: "D", finnish: stored.options[3].finnish, rationale: "Väärin." },
      ],
    })
    expect(merged.options[0].rationale).toBe("Uusi perustelu.")
    expect(merged.translation).toEqual(stored.translation)
    expect(merged.options[1].translation?.logical).toBe("Wash the car")
  })

  it("keeps the English help on a no-op edit", () => {
    const stored = storedQuestion()
    const merged = mergeQuestionEdit(stored, { finnish: stored.finnish, needsReview: true })
    expect(merged.translation).toEqual(stored.translation)
    expect(merged.options[0].translation?.literal).toBe("To-state price-estimate")
    expect(merged.needsReview).toBe(true)
  })

  it("leaves the sources and the section untouched", () => {
    const stored = storedQuestion()
    const merged = mergeQuestionEdit(stored, { learningObjective: "Uusi tavoite" })
    expect(merged.topic).toBe(stored.topic)
    expect(merged.sourceTitle).toBe(stored.sourceTitle)
    expect(merged.correctOption).toBe("A")
  })
})

describe("questionTail", () => {
  const tenWords = "yksi kaksi kolme neljä viisi kuusi seitsemän kahdeksan yhdeksän kymmenen"

  it("ignores case and spacing", () => {
    expect(questionTail("Mitä Kuljettajan  on   tehtävä")).toBe(
      questionTail("mitä kuljettajan on tehtävä"),
    )
  })

  it("keeps only the last ten words, so a different opening is still a repeat", () => {
    expect(questionTail(`Mikä seuraavista on oikein ${tenWords}`)).toBe(
      questionTail(`Kerro minulle ${tenWords}`),
    )
  })

  it("separates stems that differ inside the last ten words", () => {
    expect(questionTail(`johdanto ${tenWords}`)).not.toBe(
      questionTail(`johdanto ${tenWords} yksitoista`),
    )
  })

  it("keeps diacritics, so ä and a stay different words", () => {
    expect(questionTail("säde")).not.toBe(questionTail("sade"))
  })

  it("scopes the key by section and difficulty, so difficulties never collide", () => {
    const tail = questionTail(tenWords)
    expect(tailKey("safety", "hard", tail)).not.toBe(tailKey("safety", "normal", tail))
    expect(tailKey("safety", "normal", tail)).not.toBe(tailKey("customer-service", "normal", tail))
    expect(tailKey("safety", "normal", tail)).toBe(tailKey("safety", "normal", tail))
  })
})

describe("stemKey", () => {
  it("ignores case, spacing and punctuation", () => {
    expect(stemKey("Mitä kuljettajan on tehtävä?")).toBe(stemKey("mitä   kuljettajan on tehtävä"))
    expect(stemKey("Onko tämä oikein!!!")).toBe(stemKey("onko tämä oikein"))
  })

  it("keeps diacritics, so ä and a stay different words", () => {
    expect(stemKey("säde")).not.toBe(stemKey("sade"))
  })

  it("collapses in-batch repeats that differ only by punctuation or case", () => {
    const seen = new Set<string>()
    const batch = ["Mitä kuljettajan on tehtävä?", "mitä kuljettajan on tehtävä!"]
    const batchDuplicates = batch.filter((finnish) => {
      const key = stemKey(finnish)
      if (seen.has(key)) return true
      seen.add(key)
      return false
    })
    expect(batchDuplicates).toEqual(["mitä kuljettajan on tehtävä!"])
  })
})
