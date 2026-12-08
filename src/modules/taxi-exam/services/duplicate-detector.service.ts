import { createHash } from "node:crypto"
import { cosineSimilarity, createEmbeddings } from "../../../core/llm/embeddings.js"
import { normalizeStem } from "./question-shaper.service.js"
import type {
  TaxiExamDifficulty,
  TaxiExamDuplicateWarning,
  TaxiExamQuestion,
} from "../questions.js"

export type ExistingTaxiExamQuestion = Pick<
  TaxiExamQuestion,
  "topic" | "learningObjective" | "finnish"
> & {
  difficulty: TaxiExamDifficulty
  setTitle: string
}

export class DuplicateDetectorService {
  /**
   * Create hash for exact matching
   */
  private stemHash(
    question: Pick<TaxiExamQuestion, "topic" | "finnish">,
    difficulty: TaxiExamDifficulty,
  ): string {
    return createHash("sha256")
      .update(`${question.topic}:${difficulty}:${normalizeStem(question.finnish)}`)
      .digest("hex")
  }

  /**
   * A prior question with the same normalized stem, anywhere — the match the whole-bank
   * save guard will refuse, so the generator avoids wasting attempts on it. Section and
   * difficulty are intentionally ignored: a repeat is a repeat for the learner.
   */
  findExactDuplicate(
    question: TaxiExamQuestion,
    _difficulty: TaxiExamDifficulty,
    existing: ExistingTaxiExamQuestion[],
    inRun: TaxiExamQuestion[],
  ) {
    const key = normalizeStem(question.finnish)
    const oldMatch = existing.find((candidate) => normalizeStem(candidate.finnish) === key)
    if (oldMatch) return oldMatch
    return (
      inRun.find(
        (candidate) => candidate.id !== question.id && normalizeStem(candidate.finnish) === key,
      ) ?? null
    )
  }

  /**
   * Find duplicate warnings using hash-based and semantic similarity
   */
  async findDuplicateWarnings(
    questions: TaxiExamQuestion[],
    existing: ExistingTaxiExamQuestion[],
    difficulty: TaxiExamDifficulty,
    useSemanticCheck: boolean = true,
  ): Promise<{ warnings: TaxiExamDuplicateWarning[]; semanticChecked: boolean }> {
    // Hash-based exact matching
    const oldByHash = new Map(
      existing.map((question) => [this.stemHash(question, question.difficulty), question]),
    )
    const newByHash = new Map<string, TaxiExamQuestion>()
    const warnings: TaxiExamDuplicateWarning[] = []

    for (const question of questions) {
      const hash = this.stemHash(question, difficulty)
      const oldMatch = oldByHash.get(hash)
      const intraMatch = newByHash.get(hash)
      const exactMatch = oldMatch ?? intraMatch

      if (exactMatch) {
        warnings.push({
          questionId: question.id,
          matchQuestion: exactMatch.finnish,
          matchSetTitle: "setTitle" in exactMatch ? exactMatch.setTitle : "this draft",
          similarity: 1,
          kind: "exact",
        })
      }
      newByHash.set(hash, question)
    }

    // Semantic similarity check
    const uniqueExisting = existing
      .filter((question) => question.difficulty === difficulty)
      .slice(0, 200)
    const inputQuestions = questions.map((question) => ({
      topic: question.topic,
      text: `${question.topic}. ${question.finnish}\n${question.learningObjective}`,
    }))
    const existingTexts = uniqueExisting.map((question) => ({
      topic: question.topic,
      text: `${question.topic}. ${question.finnish}\n${question.learningObjective}`,
      question,
    }))

    const vectors = useSemanticCheck
      ? await createEmbeddings([
          ...inputQuestions.map((item) => item.text),
          ...existingTexts.map((item) => item.text),
        ])
      : null

    if (vectors) {
      const newVectors = vectors.slice(0, questions.length)
      const oldVectors = vectors.slice(questions.length)

      for (let index = 0; index < questions.length; index += 1) {
        let best: { score: number; existing: ExistingTaxiExamQuestion } | null = null

        // Check against existing questions
        for (let oldIndex = 0; oldIndex < uniqueExisting.length; oldIndex += 1) {
          if (uniqueExisting[oldIndex].topic !== questions[index].topic) continue
          const score = cosineSimilarity(newVectors[index], oldVectors[oldIndex])
          if (score >= 0.88 && (!best || score > best.score)) {
            best = { score, existing: uniqueExisting[oldIndex] }
          }
        }

        // Check within current batch
        for (let previous = 0; previous < index; previous += 1) {
          if (questions[previous].topic !== questions[index].topic) continue
          const score = cosineSimilarity(newVectors[index], newVectors[previous])
          if (score >= 0.88 && (!best || score > best.score)) {
            best = {
              score,
              existing: {
                topic: questions[previous].topic,
                learningObjective: questions[previous].learningObjective,
                finnish: questions[previous].finnish,
                difficulty,
                setTitle: "this draft",
              },
            }
          }
        }

        if (
          best &&
          !warnings.some(
            (warning) => warning.questionId === questions[index].id && warning.kind === "exact",
          )
        ) {
          warnings.push({
            questionId: questions[index].id,
            matchQuestion: best.existing.finnish,
            matchSetTitle: best.existing.setTitle,
            similarity: Math.round(best.score * 1000) / 1000,
            kind: "possible",
          })
        }
      }
    }

    return { warnings, semanticChecked: vectors !== null }
  }
}
