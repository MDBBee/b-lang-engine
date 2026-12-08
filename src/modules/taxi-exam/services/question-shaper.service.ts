import { randomInt, randomUUID } from "node:crypto"
import { logDevelopmentEvent } from "../../../core/logging.js"
import type { TaxiExamQuestion, TaxiExamQuestionSource, TaxiExamSectionId } from "../questions.js"
import type { generatedTaxiExamQuestionSchema } from "../validators/index.js"
import type { z } from "zod"
import type {
  TaxiExamCorpusSource,
  TaxiExamKnowledgeBaseService,
} from "./knowledge-base.service.js"

/** Compare question text ignoring case, accents of spacing and punctuation. */
export function normalizeStem(text: string): string {
  return text
    .normalize("NFKC")
    .toLocaleLowerCase("fi-FI")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
}

const optionIds = ["A", "B", "C", "D"] as const

/**
 * Turn a validated model answer into a stored question.
 *
 * Shared by the cloud and local paths so both get the same grounding check and
 * the same answer-key-preserving shuffle.
 */
export async function shapeQuestion(options: {
  sectionId: TaxiExamSectionId
  question: z.infer<typeof generatedTaxiExamQuestionSchema>
  sources: TaxiExamCorpusSource[]
  knowledgeBase: TaxiExamKnowledgeBaseService
}): Promise<TaxiExamQuestion> {
  const { sectionId, question, sources, knowledgeBase } = options
  const resolved = await knowledgeBase.resolveSources(question.sourceReferences, sources, sectionId)

  // Strict grounding: every corpus citation must be carried by its own file. A
  // faithful paraphrase passes; an unsupported claim fails the whole question.
  const verified = await Promise.all(
    resolved.sources.map(async (source): Promise<TaxiExamQuestionSource> => {
      if (source.type !== "corpus" || !source.path) return source
      const match = await knowledgeBase.verifyEvidence(source.path, source.quote)
      logDevelopmentEvent("taxi_exam.evidence_verified", {
        sectionId,
        path: source.path,
        method: match.method,
        score: match.score,
      })
      return { ...source, supportingPassage: match.passage }
    }),
  )

  const originalCorrectOption = question.options.find(
    (option) => option.id === question.correctOption,
  )!
  const shuffled = [...question.options]
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const swapIndex = randomInt(index + 1)
    ;[shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex], shuffled[index]]
  }
  const shuffledOptions = shuffled.map((option, index) => ({
    ...option,
    id: optionIds[index],
  })) as TaxiExamQuestion["options"]
  const { sourceReferences: _sourceReferences, ...content } = question
  const primarySource = verified[0]

  return {
    ...content,
    id: randomUUID(),
    topic: sectionId,
    options: shuffledOptions,
    correctOption: shuffledOptions.find(
      (option) => option.finnish === originalCorrectOption.finnish,
    )!.id,
    sourceTitle: primarySource.title,
    sourceUrl: primarySource.url,
    sources: verified,
    needsReview: resolved.needsReview,
  }
}
