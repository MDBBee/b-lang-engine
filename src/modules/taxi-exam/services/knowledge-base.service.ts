import { readFile } from "node:fs/promises"
import { cosineSimilarity, createEmbeddings } from "../../../core/llm/embeddings.js"
import { logDevelopmentEvent } from "../../../core/logging.js"
import { TaxiExamSourceEvidenceError } from "../errors.js"
import type { TaxiExamQuestionSource, TaxiExamSectionId } from "../questions.js"
import { TAXI_EXAM_SECTIONS } from "../questions.js"

const corpusRoot = new URL("../../../../corpus2/corpus2/", import.meta.url)
const sectionArea = Object.fromEntries(
  TAXI_EXAM_SECTIONS.map((section, index) => [section.id, index + 1]),
) as Record<TaxiExamSectionId, number>
const maxSources = 12

/** Finnish inflects heavily, so terms are compared on a short prefix. */
const stemLength = 5
const maxPassageChars = 1200

/** Share of a quote's content words that must appear in a passage. */
export const lexicalEvidenceThreshold = 0.6
/** Embedding similarity that lets a paraphrase pass when the wording differs. */
export const semanticEvidenceThreshold = 0.8
const semanticCandidateCount = 8

export type TaxiExamCorpusSource = {
  path: string
  type: "law" | "regulation" | "supporting_not_law"
  title: string
  url: string
  versionDate: string | null
  lastAmendments: string | null
  effectiveFrom: string | null
  /** Syllabus 6.x is special-group training: usable only at basic level. */
  basicLevelOnly: boolean
  text: string
}

export type TaxiExamEvidencePassage = {
  source: TaxiExamCorpusSource
  text: string
}

export type TaxiExamEvidenceMatch = {
  passage: string
  method: "lexical" | "semantic"
  score: number
}

const keywordsBySection: Record<TaxiExamSectionId, string[]> = {
  "passenger-assistance-safety": [
    "avustaminen",
    "turvallisuus",
    "matkustaja",
    "turvavyö",
    "henkilökuljetus",
  ],
  "special-passenger-needs": [
    "erityisryhmä",
    "toimintarajoite",
    "esteettömyys",
    "koulu",
    "päivähoito",
  ],
  "customer-service": ["asiakaspalvelu", "hinta", "hinnoittelu", "taksamittari", "palvelu"],
  "driver-rights-obligations": [
    "taksinkuljettaja",
    "velvollisuus",
    "ajolupa",
    "työsopimus",
    "työaika",
  ],
  "transport-traffic-safety": [
    "liikenneturvallisuus",
    "liikennesääntö",
    "nopeus",
    "renkaat",
    "ajoneuvo",
  ],
}

/** Finnish vocabulary for a section, used to retrieve evidence. */
export function sectionSearchTerms(sectionId: TaxiExamSectionId, focus = "") {
  const section = TAXI_EXAM_SECTIONS.find((item) => item.id === sectionId)
  return [
    ...new Set([...keywordsBySection[sectionId], ...words(`${section?.title ?? ""} ${focus}`)]),
  ]
}

let indexRowsPromise: Promise<IndexRow[]> | null = null
const sourceCache = new Map<string, Promise<TaxiExamCorpusSource>>()

type IndexRow = {
  path: string
  title: string
  type: string
  status: string
  areas: number[]
  use: string
}

export class TaxiExamKnowledgeBaseService {
  async getSources(sectionId: TaxiExamSectionId, focus = "", limit = maxSources) {
    const rows = await (indexRowsPromise ??= readIndex())
    const area = sectionArea[sectionId]
    const eligible = rows.filter(
      (row) =>
        row.areas.includes(area) &&
        row.use === "yes" &&
        ((row.status === "in_force" && (row.type === "law" || row.type === "regulation")) ||
          (row.status === "supporting_not_law" && row.type === "supporting_not_law")),
    )
    const documents = await Promise.all(eligible.map((row) => cachedSource(row)))
    const section = TAXI_EXAM_SECTIONS.find((item) => item.id === sectionId)!
    const terms = [...keywordsBySection[sectionId], ...words(`${section.title} ${focus}`)]
    return documents
      .map((source) => ({ source, score: sourceScore(source, terms) }))
      .sort((left, right) => {
        const syllabusDifference =
          Number(right.source.path.includes(`s4-${area}.md`)) -
          Number(left.source.path.includes(`s4-${area}.md`))
        if (syllabusDifference) return syllabusDifference
        if (right.score !== left.score) return right.score - left.score
        if (left.source.type === "supporting_not_law" && right.source.type !== "supporting_not_law")
          return 1
        if (right.source.type === "supporting_not_law" && left.source.type !== "supporting_not_law")
          return -1
        return (right.source.versionDate ?? "").localeCompare(left.source.versionDate ?? "")
      })
      .slice(0, limit)
      .map(({ source }) => source)
  }

  /**
   * Rank corpus passages for a section's Finnish search terms.
   *
   * Returns an empty array when nothing matches. The caller reports that as a
   * source gap rather than handing the model arbitrary passages, which is how
   * ungrounded questions used to get written.
   */
  searchPassages(
    sources: TaxiExamCorpusSource[],
    terms: string[],
    options: { limit?: number } = {},
  ): TaxiExamEvidencePassage[] {
    const limit = options.limit ?? 6
    return sources
      .flatMap((source) =>
        passagesOf(source.text).map((text) => ({
          source,
          text,
          score: textScore(`${source.title} ${text}`, terms),
        })),
      )
      .filter((passage) => passage.score > 0)
      .sort((left, right) => right.score - left.score || right.text.length - left.text.length)
      .slice(0, limit)
      .map(({ source, text }) => ({ source, text }))
  }

  /**
   * Check that a cited supporting statement is carried by a passage in the cited
   * corpus file. A faithful paraphrase passes; an unsupported claim does not.
   *
   * Throws TaxiExamSourceEvidenceError when neither pass finds support, and
   * otherwise returns the matched corpus passage so an admin sees the real text.
   */
  async verifyEvidence(
    path: string,
    quote: string,
    options: { semantic?: boolean } = {},
  ): Promise<TaxiExamEvidenceMatch> {
    const source = await this.sourceByPath(path)
    if (!source)
      throw new TaxiExamSourceEvidenceError(
        `The cited corpus file ${path} is not in the knowledge base.`,
      )

    const passages = passagesOf(source.text)
    if (!passages.length)
      throw new TaxiExamSourceEvidenceError(
        `The cited corpus file ${path} has no readable passages.`,
      )
    const quoteTerms = words(normalizeForEvidence(quote))
    if (!quoteTerms.length)
      throw new TaxiExamSourceEvidenceError(
        "The cited supporting statement has no content words to verify.",
      )

    // Lexical pass: content-word overlap on stems, so inflected forms still match.
    const ranked = passages
      .map((passage) => ({
        passage,
        score: textScore(normalizeForEvidence(passage), quoteTerms) / quoteTerms.length,
      }))
      .sort((left, right) => right.score - left.score)
    const bestLexical = ranked[0]
    if (bestLexical && bestLexical.score >= lexicalEvidenceThreshold) {
      return { passage: bestLexical.passage, method: "lexical", score: round(bestLexical.score) }
    }

    // Semantic pass: the wording differs, but the meaning may still be carried.
    const candidates = ranked.slice(0, semanticCandidateCount).map((item) => item.passage)
    const vectors =
      options.semantic === false
        ? null
        : await createEmbeddings([
            normalizeForEvidence(quote),
            ...candidates.map(normalizeForEvidence),
          ])
    let semanticScore: number | null = null
    if (vectors) {
      const [quoteVector, ...passageVectors] = vectors
      let bestIndex = -1
      let bestScore = -1
      passageVectors.forEach((vector, index) => {
        const score = cosineSimilarity(quoteVector, vector)
        if (score > bestScore) {
          bestScore = score
          bestIndex = index
        }
      })
      semanticScore = round(bestScore)
      if (bestIndex >= 0 && bestScore >= semanticEvidenceThreshold) {
        return { passage: candidates[bestIndex], method: "semantic", score: semanticScore }
      }
    }

    logDevelopmentEvent("taxi_exam.evidence_rejected", {
      path,
      lexicalScore: round(bestLexical?.score ?? 0),
      semanticScore,
    })
    throw new TaxiExamSourceEvidenceError(
      `The supporting statement cited for ${path} is not supported by any passage in that file. Quote the passage that states the rule.`,
    )
  }

  async resolveSources(
    references: Array<{
      type: TaxiExamQuestionSource["type"]
      sourceType: NonNullable<TaxiExamQuestionSource["sourceType"]> | null
      path: string | null
      title: string
      url: string | null
      quote: string
      versionDate: string | null
      effectiveFrom: string | null
    }>,
    allowedSources: TaxiExamCorpusSource[],
    _sectionId: TaxiExamSectionId,
  ): Promise<{ sources: TaxiExamQuestionSource[]; needsReview: boolean }> {
    const sources = references.map((reference): TaxiExamQuestionSource => {
      if (reference.type === "corpus") {
        const path = cleanSourceText(reference.path ?? "")
        const source = allowedSources.find((item) => cleanSourceText(item.path) === path)
        if (source)
          return {
            type: "corpus",
            sourceType: source.type,
            path: source.path,
            title: source.title,
            url: source.url || null,
            quote: cleanSourceText(reference.quote).slice(0, 300),
            versionDate: source.versionDate,
            lastAmendments: source.lastAmendments,
            effectiveFrom: source.effectiveFrom,
          }
        return {
          type: "general_knowledge",
          sourceType: "general_knowledge",
          path: null,
          title: cleanSourceText(reference.title) || "Unverified generated source",
          url: null,
          quote: cleanSourceText(reference.quote).slice(0, 300),
          versionDate: null,
          effectiveFrom: "unknown",
        }
      }

      if (reference.type === "official_external") {
        return {
          ...reference,
          sourceType: reference.sourceType ?? "official_guidance",
          path: null,
          title: cleanSourceText(reference.title) || "External source (review)",
          url: isUrl(reference.url) ? reference.url! : null,
          quote: cleanSourceText(reference.quote).slice(0, 300),
        }
      }

      return {
        ...reference,
        sourceType: "general_knowledge",
        path: null,
        url: null,
        title: cleanSourceText(reference.title) || "General knowledge (requires review)",
        quote: cleanSourceText(reference.quote).slice(0, 300),
      }
    })

    // A missing section-level date is normal in this corpus and says nothing
    // about the question, so it no longer flags review. Only non-law evidence does.
    return {
      sources,
      needsReview: sources.some(
        (source) =>
          source.type !== "corpus" ||
          source.sourceType === "supporting_not_law" ||
          source.sourceType === "general_knowledge",
      ),
    }
  }

  private async sourceByPath(path: string) {
    const rows = await (indexRowsPromise ??= readIndex())
    const cleaned = cleanSourceText(path)
    const row = rows.find((candidate) => candidate.path === cleaned)
    return row ? cachedSource(row) : null
  }
}

function cachedSource(row: IndexRow) {
  let source = sourceCache.get(row.path)
  if (!source) {
    source = readSource(row).catch((error) => {
      sourceCache.delete(row.path)
      throw error
    })
    sourceCache.set(row.path, source)
  }
  return source
}

async function readIndex(): Promise<IndexRow[]> {
  const markdown = await readFile(new URL("index.md", corpusRoot), "utf8")
  return markdown.split(/\r?\n/).flatMap((line) => {
    if (!line.startsWith("|") || line.startsWith("|---")) return []
    const [path, title, type, status, areas, use] = line
      .split("|")
      .slice(1, -1)
      .map((cell) => cell.trim())
    if (!path || path === "path") return []
    return [
      {
        path,
        title,
        type,
        status,
        areas: areas === "-" ? [] : areas.split(",").map(Number),
        use,
      },
    ]
  })
}

async function readSource(row: IndexRow): Promise<TaxiExamCorpusSource> {
  const content = await readFile(new URL(row.path, corpusRoot), "utf8")
  const [, frontmatter = "", body = content] = content.split(/^---\s*$/m, 3)
  const metadata = new Map(
    frontmatter.split(/\r?\n/).flatMap((line) => {
      const separator = line.indexOf(":")
      return separator < 0
        ? []
        : [[line.slice(0, separator).trim(), line.slice(separator + 1).trim()]]
    }),
  )
  return {
    path: row.path,
    type: row.type as TaxiExamCorpusSource["type"],
    title: metadata.get("title") || row.title,
    url: metadata.get("url") || "",
    versionDate: metadata.get("version_date") || null,
    lastAmendments: metadata.get("last_amendments") || null,
    effectiveFrom: metadata.get("effective_from") || null,
    basicLevelOnly: metadata.get("basic_level_only") === "yes",
    text: body.trim(),
  }
}

/** Split a source into retrievable passages: one momentti or paragraph each. */
export function passagesOf(text: string): string[] {
  return text
    .split(/\n\s*\n+/u)
    .map((part) => part.trim())
    .filter(Boolean)
    .flatMap((part) => {
      if (part.length <= maxPassageChars) return [part]
      const chunks: string[] = []
      for (let offset = 0; offset < part.length; offset += maxPassageChars) {
        chunks.push(part.slice(offset, offset + maxPassageChars))
      }
      return chunks
    })
}

/** Framing a faithful paraphrase may add around a legal claim. */
const framingPhrases = [
  "lain mukaan",
  "laissa todetaan",
  "laissa säädetään",
  "säädetään, että",
  "säädetään että",
  "according to the law",
  "the law states",
  "under the law",
  "the act states",
]

export function normalizeForEvidence(value: string): string {
  let text = value
    .normalize("NFKC")
    .replace(/­/gu, "")
    .replace(/-\s*\r?\n\s*/gu, "")
    .replace(/\s+/gu, " ")
    .toLocaleLowerCase("fi-FI")
    .trim()
  for (const phrase of framingPhrases) text = text.split(phrase).join(" ")
  return text.replace(/\s+/gu, " ").trim()
}

function words(value: string) {
  return [
    ...new Set(
      value
        .normalize("NFKC")
        .toLocaleLowerCase("fi-FI")
        .match(/[\p{L}\p{N}]{4,}/gu) ?? [],
    ),
  ]
}

function stemsOf(values: string[]) {
  return new Set(values.map((value) => value.slice(0, stemLength)))
}

function sourceScore(source: TaxiExamCorpusSource, terms: string[]) {
  return textScore(`${source.title} ${source.text}`, terms)
}

/** How many distinct terms have a stem present in the text. */
function textScore(text: string, terms: string[]) {
  const haystack = stemsOf(words(text))
  let score = 0
  for (const term of stemsOf(terms)) if (haystack.has(term)) score += 1
  return score
}

function round(value: number) {
  return Math.round(value * 1000) / 1000
}

function cleanSourceText(value: string) {
  return value
    .trim()
    .replace(/^[_*`]+|[_*`]+$/gu, "")
    .trim()
}

function isUrl(value: string | null | undefined): value is string {
  if (!value) return false
  try {
    const url = new URL(value)
    return url.protocol === "http:" || url.protocol === "https:"
  } catch {
    return false
  }
}
