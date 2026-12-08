import { logDevelopmentEvent } from "../../../core/logging.js"
import { TAXI_EXAM_SECTIONS, type TaxiExamQuestion, type TaxiExamSectionId } from "../questions.js"
import { taxiExamGeneratedResponseSchema, type GenerateTaxiExamInput } from "../validators/index.js"
import { allocateSectionCounts, countPlannedQuestions } from "./allocation.service.js"
import { normalizeStem, shapeQuestion } from "./question-shaper.service.js"
import { buildQuestionPrompt, buildSystemPrompt } from "./prompt-builder.service.js"
import {
  TaxiExamKnowledgeBaseService,
  sectionSearchTerms,
  type TaxiExamCorpusSource,
  type TaxiExamEvidencePassage,
} from "./knowledge-base.service.js"
import type { ExistingTaxiExamQuestion } from "./duplicate-detector.service.js"

const knowledgeBase = new TaxiExamKnowledgeBaseService()

export class LocalGenerationService {
  async preparePlan(
    input: GenerateTaxiExamInput,
    existing: ExistingTaxiExamQuestion[],
    blueprint?: TaxiExamQuestion[],
  ) {
    const batches = this.createBatchPlan(input, existing, blueprint)
    const totalQuestions = countPlannedQuestions(
      allocateSectionCounts(input.questionCount, input.sectionId, blueprint),
    )
    const passagesBySection = new Map<TaxiExamQuestion["topic"], TaxiExamEvidencePassage[]>()
    for (const batch of batches) {
      if (passagesBySection.has(batch.sectionId)) continue
      const sources = await knowledgeBase.getSources(batch.sectionId, input.customPrompt, 1000)
      const terms = sectionSearchTerms(batch.sectionId, input.customPrompt)
      passagesBySection.set(
        batch.sectionId,
        knowledgeBase.searchPassages(sources, terms, { limit: 8 }),
      )
    }
    return {
      totalQuestions,
      systemPrompt: buildSystemPrompt(input.difficulty),
      existingQuestions: existing,
      passagesBySection: Object.fromEntries(
        [...passagesBySection].map(([sectionId, passages]) => [
          sectionId,
          passages.map(({ source, text }) => ({
            path: source.path,
            title: source.title,
            sourceType: source.type,
            versionDate: source.versionDate,
            text,
          })),
        ]),
      ),
      searchTermsBySection: Object.fromEntries(
        batches.map((batch) => [
          batch.sectionId,
          sectionSearchTerms(batch.sectionId, input.customPrompt),
        ]),
      ),
      batches: batches.map((batch) => ({
        ...batch,
        sectionTitle: TAXI_EXAM_SECTIONS.find((section) => section.id === batch.sectionId)!.title,
        userPrompt: buildQuestionPrompt({
          input,
          sectionId: batch.sectionId,
          sectionTitle: TAXI_EXAM_SECTIONS.find((section) => section.id === batch.sectionId)!.title,
          passages: passagesBySection.get(batch.sectionId) ?? [],
          // Whole-bank scope: avoid repeating any recent question, not just this section
          // and difficulty. The 300-row cap stays upstream in getRecentTaxiQuestions.
          avoid: existing.map((question) => question.finnish),
          objectives: batch.objectives,
        }),
      })),
    }
  }

  async validateQuestion(sectionId: TaxiExamSectionId, customPrompt: string, rawQuestion: unknown) {
    const sources = await knowledgeBase.getSources(sectionId, customPrompt, 1000)
    if (!sources.length)
      throw new Error("No eligible taxi-exam source material was found for this section.")
    const [question] = await this.shapeGeneratedBatch(
      sectionId,
      1,
      {
        questions: [rawQuestion],
        sourceGap: null,
      },
      sources,
    )
    return question
  }

  private createBatchPlan(
    input: GenerateTaxiExamInput,
    existing: ExistingTaxiExamQuestion[],
    blueprint?: TaxiExamQuestion[],
  ) {
    const counts = allocateSectionCounts(input.questionCount, input.sectionId, blueprint)
    const batches: {
      sectionId: TaxiExamQuestion["topic"]
      objectives: string[]
    }[] = []

    for (const section of TAXI_EXAM_SECTIONS) {
      let remaining = counts[section.id]
      let sectionGenerated = 0
      const objectives =
        blueprint
          ?.filter((question) => question.topic === section.id)
          .map((question) => question.learningObjective) ?? []

      // One task per question.
      while (remaining > 0) {
        batches.push({
          sectionId: section.id,
          objectives: objectives.slice(sectionGenerated, sectionGenerated + 1),
        })
        remaining -= 1
        sectionGenerated += 1
      }
    }

    return batches
  }

  private async shapeGeneratedBatch(
    sectionId: TaxiExamSectionId,
    batchCount: number,
    parsed: unknown,
    sources: TaxiExamCorpusSource[],
  ): Promise<TaxiExamQuestion[]> {
    const result = taxiExamGeneratedResponseSchema.safeParse(parsed)
    if (!result.success) {
      const issueSummary = result.error.issues
        .slice(0, 5)
        .map((issue) => `${issue.path.join(".") || "response"}: ${issue.message}`)
        .join("; ")
      logDevelopmentEvent("taxi_exam.batch_schema_invalid", {
        sectionId,
        expectedQuestions: batchCount,
        issues: result.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      })
      throw new Error(`The model response failed validation: ${issueSummary}`)
    }
    if (result.data.sourceGap) {
      throw new Error(
        `The source material does not support this question: ${result.data.sourceGap.topic}. ${result.data.sourceGap.missing}`,
      )
    }
    if (result.data.questions.length !== batchCount) {
      logDevelopmentEvent("taxi_exam.batch_count_mismatch", {
        sectionId,
        expectedQuestions: batchCount,
        actualQuestions: result.data.questions.length,
      })
      throw new Error(
        `The model returned ${result.data.questions.length} questions; ${batchCount} were requested.`,
      )
    }

    for (const question of result.data.questions) {
      if (new Set(question.options.map((option) => option.id)).size !== 4) {
        throw new Error("The model returned duplicate answer labels. Please try again.")
      }
      if (new Set(question.options.map((option) => normalizeStem(option.finnish))).size !== 4) {
        throw new Error("The model returned duplicate answer choices. Please try again.")
      }
    }

    // Same shaping, grounding check and shuffle as the cloud path.
    return Promise.all(
      result.data.questions.map((question) =>
        shapeQuestion({ sectionId, question, sources, knowledgeBase }),
      ),
    )
  }
}
