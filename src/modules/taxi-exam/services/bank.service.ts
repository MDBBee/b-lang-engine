import { and, asc, desc, eq, isNull, or, sql } from "drizzle-orm"
import { db } from "../../../core/database/index.js"
import { taxiExamQuestionBank } from "../../../core/database/schema.js"
import { TaxiExamError, TaxiExamSourceEvidenceError } from "../errors.js"
import { taxiExamModelRejection } from "../../../core/llm/catalogue.js"
import { generationModels } from "../../settings/service.js"
import { generateQuestionHelp } from "./question-help.service.js"
import type {
  TaxiExamDifficulty,
  TaxiExamQuestion,
  TaxiExamQuestionHelp,
  TaxiExamSectionId,
} from "../questions.js"
import {
  generateTaxiExamSchema,
  taxiExamSavedQuestionSchema,
  type GenerateBankQuestionsInput,
  type UpdateBankQuestionInput,
} from "../validators/index.js"
import {
  findBankDuplicate,
  findDuplicateReport,
  lockBank,
  stemKey,
} from "./question-uniqueness.service.js"
import { findTailOwner, forgetTail, questionTail, setTail } from "./question-tail.service.js"
import { getTaxiExamBankAvailability, saveGeneratedQuestionsToBank } from "./bank-exam.service.js"
import { BatchGeneratorService } from "./batch-generator.service.js"
import { LocalGenerationService } from "./local-generation.service.js"
import { TaxiExamKnowledgeBaseService, sectionSearchTerms } from "./knowledge-base.service.js"

export type BankQuestion = {
  questionId: string
  difficulty: TaxiExamDifficulty
  acceptedAt: string
  reviewedAt: string | null
  question: TaxiExamQuestion
}

/**
 * Rebuild the help payload from a question that already carries it, or null when any
 * part is missing — a partial cache is regenerated rather than shown with gaps.
 */
function helpFromQuestion(
  questionId: string,
  question: TaxiExamQuestion,
): TaxiExamQuestionHelp | null {
  if (!question.translation) return null

  const options = question.options.flatMap((option) =>
    option.translation ? [{ optionId: option.id, ...option.translation }] : [],
  )
  // All four or none: a half-translated question is regenerated rather than shown
  // with blanks under some answers.
  if (options.length !== question.options.length) return null

  return { questionId, question: question.translation, options }
}

/**
 * Read and write the shared taxi-exam question bank.
 *
 * The bank is shared between admins, so a question is addressed by its
 * questionId alone and not scoped to whoever generated it. Both the admin HTTP
 * routes and the MCP tools go through this one service.
 */
export class TaxiExamBankService {
  private batchGenerator = new BatchGeneratorService()
  private localGeneration = new LocalGenerationService()
  private knowledgeBase = new TaxiExamKnowledgeBaseService()

  /**
   * Corpus passages to ground a new question. A quote cited in createQuestion
   * must come from this text, or the evidence check rejects it.
   */
  async sectionSources(sectionId: TaxiExamSectionId, focus = "") {
    const sources = await this.knowledgeBase.getSources(sectionId, focus, 1000)
    const passages = this.knowledgeBase.searchPassages(
      sources,
      sectionSearchTerms(sectionId, focus),
      { limit: 10 },
    )
    return passages.map(({ source, text }) => ({
      path: source.path,
      title: source.title,
      url: source.url,
      type: source.type,
      text,
    }))
  }

  /** Sections with their approved counts, split by difficulty. */
  listSections() {
    return getTaxiExamBankAvailability()
  }

  async listSectionQuestions(
    sectionId: TaxiExamSectionId,
    difficulty?: TaxiExamDifficulty,
    page?: { limit?: number; offset?: number },
  ): Promise<BankQuestion[]> {
    const rows = await db
      .select({
        questionId: taxiExamQuestionBank.questionId,
        difficulty: taxiExamQuestionBank.difficulty,
        acceptedAt: taxiExamQuestionBank.acceptedAt,
        reviewedAt: taxiExamQuestionBank.reviewedAt,
        question: taxiExamQuestionBank.question,
      })
      .from(taxiExamQuestionBank)
      .where(
        and(
          eq(taxiExamQuestionBank.sectionId, sectionId),
          eq(taxiExamQuestionBank.status, "published"),
          ...(difficulty ? [eq(taxiExamQuestionBank.difficulty, difficulty)] : []),
        ),
      )
      // A batch save stamps every question with one acceptedAt, so the id breaks
      // the tie and keeps the review order stable across reloads.
      .orderBy(desc(taxiExamQuestionBank.acceptedAt), asc(taxiExamQuestionBank.questionId))
      // Unbounded by default: the admin UI reads a section and paginates it itself.
      .limit(page?.limit ?? Number.MAX_SAFE_INTEGER)
      .offset(page?.offset ?? 0)

    return rows.map((row) => toBankQuestion(row))
  }

  /** One question by its UUID. 404 when the id is unknown or the question is retired. */
  async getQuestionById(questionId: string): Promise<BankQuestion> {
    const [row] = await db
      .select({
        questionId: taxiExamQuestionBank.questionId,
        difficulty: taxiExamQuestionBank.difficulty,
        acceptedAt: taxiExamQuestionBank.acceptedAt,
        reviewedAt: taxiExamQuestionBank.reviewedAt,
        question: taxiExamQuestionBank.question,
      })
      .from(taxiExamQuestionBank)
      .where(
        and(
          eq(taxiExamQuestionBank.questionId, questionId),
          eq(taxiExamQuestionBank.status, "published"),
        ),
      )
      .limit(1)
    if (!row) throw new TaxiExamError("Question not found.", 404, "QUESTION_NOT_FOUND")
    return toBankQuestion(row)
  }

  /**
   * One question by its 1-based position within a section, in the same order the admin
   * UI shows: newest first, with id as the tie-breaker. Lets an agent address "the first
   * question in Passenger assistance" without pulling the whole list.
   */
  async getQuestionByPosition(
    sectionId: TaxiExamSectionId,
    position: number,
  ): Promise<BankQuestion> {
    if (!Number.isInteger(position) || position < 1) {
      throw new TaxiExamError("Position must be a positive whole number.", 400, "VALIDATION_ERROR")
    }
    const [row] = await db
      .select({
        questionId: taxiExamQuestionBank.questionId,
        difficulty: taxiExamQuestionBank.difficulty,
        acceptedAt: taxiExamQuestionBank.acceptedAt,
        reviewedAt: taxiExamQuestionBank.reviewedAt,
        question: taxiExamQuestionBank.question,
      })
      .from(taxiExamQuestionBank)
      .where(
        and(
          eq(taxiExamQuestionBank.sectionId, sectionId),
          eq(taxiExamQuestionBank.status, "published"),
        ),
      )
      .orderBy(desc(taxiExamQuestionBank.acceptedAt), asc(taxiExamQuestionBank.questionId))
      .limit(1)
      .offset(position - 1)
    if (!row)
      throw new TaxiExamError(
        "No question at that position in this section.",
        404,
        "QUESTION_NOT_FOUND",
      )
    return toBankQuestion(row)
  }

  /**
   * Apply wording corrections to a question already in the bank.
   *
   * Every check runs inside the bank lock: both the stem key and the question tail are
   * string comparisons, so nothing here needs a network call.
   */
  async updateQuestion(questionId: string, input: UpdateBankQuestionInput): Promise<BankQuestion> {
    return db.transaction(async (tx) => {
      await lockBank(tx)
      const [row] = await tx
        .select()
        .from(taxiExamQuestionBank)
        .where(
          and(
            eq(taxiExamQuestionBank.questionId, questionId),
            eq(taxiExamQuestionBank.status, "published"),
          ),
        )
        .limit(1)
      if (!row) throw new TaxiExamError("Question not found.", 404, "QUESTION_NOT_FOUND")

      const stored = row.question as TaxiExamQuestion
      const difficulty = input.difficulty ?? (row.difficulty as TaxiExamDifficulty)
      const merged = mergeQuestionEdit(stored, input)

      // The saved-question schema carries the cross-field rules an edit can break,
      // such as two options ending up with the same text.
      const parsed = taxiExamSavedQuestionSchema.safeParse(merged)
      if (!parsed.success) {
        throw new TaxiExamError(
          parsed.error.issues[0]?.message ?? "The edited question is not valid.",
          400,
          "VALIDATION_ERROR",
        )
      }

      // Only a reworded stem can introduce a repeat; the scope is the whole bank.
      if (merged.finnish !== stored.finnish) {
        const duplicate = await findBankDuplicate(tx, stemKey(merged.finnish), questionId)
        if (duplicate) {
          throw new TaxiExamError(
            "Another question in the bank already asks this.",
            409,
            "DUPLICATE_QUESTION",
          )
        }
      }

      // The tail guard is scoped to section + difficulty, so an edit has to clear it
      // whenever either the stem or the difficulty moved. Checked before the write so the
      // scope unique index can never be the thing that fails.
      const tailRow = {
        sectionId: row.sectionId,
        difficulty,
        questionId,
        tail: questionTail(parsed.data.finnish),
      }
      const tailOwner = await findTailOwner(tx, tailRow)
      if (tailOwner) {
        throw new TaxiExamError(
          "Another question of this difficulty in this section ends with the same words.",
          409,
          "DUPLICATE_QUESTION_TAIL",
        )
      }
      await setTail(tx, tailRow)

      const [updated] = await tx
        .update(taxiExamQuestionBank)
        .set({
          question: parsed.data,
          difficulty,
          stemKey: stemKey(parsed.data.finnish),
        })
        .where(eq(taxiExamQuestionBank.questionId, questionId))
        .returning({
          questionId: taxiExamQuestionBank.questionId,
          difficulty: taxiExamQuestionBank.difficulty,
          acceptedAt: taxiExamQuestionBank.acceptedAt,
          reviewedAt: taxiExamQuestionBank.reviewedAt,
          question: taxiExamQuestionBank.question,
        })

      return toBankQuestion(updated)
    })
  }

  /**
   * English help for one bank question, generated on demand and cached in the
   * question's own JSON.
   *
   * Bank questions belong to no set, and `taxi_exam_question_help.set_id` is NOT NULL,
   * so that table cannot hold this. The question's optional `english`,
   * `questionBreakdown` and per-option help fields are exactly what
   * `taxiExamSavedQuestionSchema` keeps them for, and being jsonb it needs no migration.
   * A second request therefore costs no tokens.
   *
   * Stored help is always returned, verified or not. Generating *new* help requires a
   * verified question (reviewedAt set and needsReview false), so an unverified question
   * that could still change is not translated yet.
   */
  async questionHelp(questionId: string, userId: string): Promise<TaxiExamQuestionHelp> {
    const [row] = await db
      .select({
        question: taxiExamQuestionBank.question,
        reviewedAt: taxiExamQuestionBank.reviewedAt,
      })
      .from(taxiExamQuestionBank)
      .where(
        and(
          eq(taxiExamQuestionBank.questionId, questionId),
          eq(taxiExamQuestionBank.status, "published"),
        ),
      )
      .limit(1)
    if (!row) throw new TaxiExamError("Question not found.", 404, "QUESTION_NOT_FOUND")

    const question = row.question as TaxiExamQuestion
    const cached = helpFromQuestion(questionId, question)
    if (cached) return cached

    const verified = row.reviewedAt !== null && !question.needsReview
    if (!verified) {
      throw new TaxiExamError(
        "Mark this question reviewed before generating English help.",
        409,
        "QUESTION_NOT_VERIFIED",
      )
    }

    const [model] = await generationModels(userId, "taxi-exam")
    if (!model) {
      throw new TaxiExamError(
        "No model in the catalogue can generate English help.",
        409,
        "NO_MODEL_AVAILABLE",
      )
    }

    const generated = await generateQuestionHelp(question, model)
    const merged: TaxiExamQuestion = {
      ...question,
      translation: generated.question,
      options: question.options.map((option) => {
        const help = generated.options.find((item) => item.optionId === option.id)
        // The Finnish `rationale` is left untouched — only the translation is added.
        return help
          ? { ...option, translation: { literal: help.literal, logical: help.logical } }
          : option
      }),
    }

    await db
      .update(taxiExamQuestionBank)
      .set({ question: merged })
      .where(eq(taxiExamQuestionBank.questionId, questionId))

    return { questionId, question: generated.question, options: generated.options }
  }

  /**
   * Mark a question reviewed: stamp reviewedAt, which drops the "new" tag the
   * view shows inside its review window, and clear the generator's needsReview
   * flag so one click removes both tags.
   */
  async markReviewed(questionId: string): Promise<BankQuestion> {
    const [row] = await db
      .select({ question: taxiExamQuestionBank.question })
      .from(taxiExamQuestionBank)
      .where(
        and(
          eq(taxiExamQuestionBank.questionId, questionId),
          eq(taxiExamQuestionBank.status, "published"),
        ),
      )
      .limit(1)
    if (!row) throw new TaxiExamError("Question not found.", 404, "QUESTION_NOT_FOUND")

    // Reviewing clears both review tags: the generator's needsReview and the paraphrase
    // guard's "possible repeat" note, so one click removes everything the admin acted on.
    const question = { ...(row.question as TaxiExamQuestion), needsReview: false }
    delete question.similarTo

    const [updated] = await db
      .update(taxiExamQuestionBank)
      .set({ reviewedAt: new Date(), question })
      .where(
        and(
          eq(taxiExamQuestionBank.questionId, questionId),
          eq(taxiExamQuestionBank.status, "published"),
        ),
      )
      .returning({
        questionId: taxiExamQuestionBank.questionId,
        difficulty: taxiExamQuestionBank.difficulty,
        acceptedAt: taxiExamQuestionBank.acceptedAt,
        reviewedAt: taxiExamQuestionBank.reviewedAt,
        question: taxiExamQuestionBank.question,
      })
    if (!updated) throw new TaxiExamError("Question not found.", 404, "QUESTION_NOT_FOUND")

    return toBankQuestion(updated)
  }

  /**
   * The review queue: published questions nobody has cleared yet, or that a generator
   * flagged, newest first, with per-section totals.
   *
   * This exists because the queue is the job an admin actually has — "what still needs
   * looking at", "clear the batch I just generated". Without it, the only way to find
   * them was to read every question in every section and work it out, which is far more
   * than either a person or an agent should have to hold.
   */
  async listPendingReview(sectionId?: TaxiExamSectionId, limit = 25) {
    const rows = await db
      .select({
        sectionId: taxiExamQuestionBank.sectionId,
        questionId: taxiExamQuestionBank.questionId,
        difficulty: taxiExamQuestionBank.difficulty,
        acceptedAt: taxiExamQuestionBank.acceptedAt,
        reviewedAt: taxiExamQuestionBank.reviewedAt,
        question: taxiExamQuestionBank.question,
      })
      .from(taxiExamQuestionBank)
      .where(
        and(
          eq(taxiExamQuestionBank.status, "published"),
          ...(sectionId ? [eq(taxiExamQuestionBank.sectionId, sectionId)] : []),
          or(
            isNull(taxiExamQuestionBank.reviewedAt),
            sql`${taxiExamQuestionBank.question}->>'needsReview' = 'true'`,
          ),
        ),
      )
      .orderBy(desc(taxiExamQuestionBank.acceptedAt), asc(taxiExamQuestionBank.questionId))

    const bySection = new Map<string, number>()
    for (const row of rows) bySection.set(row.sectionId, (bySection.get(row.sectionId) ?? 0) + 1)

    return {
      pendingTotal: rows.length,
      bySection: [...bySection].map(([id, pending]) => ({ sectionId: id, pending })),
      returned: Math.min(rows.length, limit),
      questions: rows.slice(0, limit).map(toBankQuestion),
    }
  }

  /**
   * Mark several questions reviewed in one call, so clearing a generated batch is one
   * action rather than one per question. Each id goes through markReviewed, so the tags
   * cleared are identical to the single-question path.
   *
   * Outcomes are reported per id instead of aborting the batch: a stale id in a list of
   * forty should not silently undo the thirty-nine that worked.
   */
  async markManyReviewed(questionIds: string[]) {
    const reviewed: string[] = []
    const failed: { questionId: string; error: string }[] = []
    for (const questionId of questionIds) {
      try {
        await this.markReviewed(questionId)
        reviewed.push(questionId)
      } catch (error) {
        failed.push({
          questionId,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
    return { reviewed, failed, reviewedCount: reviewed.length, failedCount: failed.length }
  }

  /** Audit the bank for exact repeats. Read-only. */
  async findDuplicates(sectionId?: TaxiExamSectionId) {
    return findDuplicateReport(sectionId)
  }

  /** Delete a question and forget its tail, so that wording can be generated again. */
  async deleteQuestion(questionId: string) {
    await db.transaction(async (tx) => {
      const result = await tx
        .delete(taxiExamQuestionBank)
        .where(eq(taxiExamQuestionBank.questionId, questionId))
      if (result.rowCount === 0) {
        throw new TaxiExamError("Question not found.", 404, "QUESTION_NOT_FOUND")
      }
      await forgetTail(tx, questionId)
    })
  }

  /**
   * Save a question written by an agent. The corpus evidence check runs first,
   * so a cited quote that no source carries is rejected rather than stored.
   */
  async createQuestion(
    userId: string,
    sectionId: TaxiExamSectionId,
    difficulty: TaxiExamDifficulty,
    rawQuestion: unknown,
  ) {
    let question: TaxiExamQuestion
    try {
      question = await this.localGeneration.validateQuestion(sectionId, "", rawQuestion)
    } catch (error) {
      if (error instanceof TaxiExamSourceEvidenceError) {
        throw new TaxiExamError(error.message, 400, "SOURCE_EVIDENCE_INVALID")
      }
      if (error instanceof TaxiExamError) throw error
      throw new TaxiExamError(
        error instanceof Error ? error.message : "The question is not valid.",
        400,
        "INVALID_QUESTION",
      )
    }

    const saved = await saveGeneratedQuestionsToBank(userId, difficulty, [question])
    return { question, ...saved }
  }

  /**
   * Generate questions straight into the bank, one LLM call each.
   *
   * Unlike the SSE path this returns once, so a failed question is reported
   * instead of ending the run.
   */
  async generateQuestions(userId: string, input: GenerateBankQuestionsInput) {
    // No model named in the request means "whatever the catalogue offers". Resolved
    // here rather than defaulted in the zod schema, because a model id written into
    // the code would outlive the llm_models row it names.
    const [firstEligible] = input.model
      ? [input.model]
      : await generationModels(userId, "taxi-exam")
    const model = firstEligible
    if (!model) {
      throw new TaxiExamError(
        "No model in the catalogue can generate questions. Add one that supports JSON-schema output.",
        409,
        "NO_MODEL_AVAILABLE",
      )
    }

    const settings = generateTaxiExamSchema.parse({
      questionCount: input.count,
      sectionId: input.sectionId,
      difficulty: input.difficulty,
      provider: "openrouter",
      model,
      customPrompt: "",
    })

    const rejection = await taxiExamModelRejection(settings.model)
    if (rejection) throw new TaxiExamError(rejection, 400, "UNSUPPORTED_MODEL")

    const existing = await this.listSectionQuestions(input.sectionId)
    const avoid = existing.map((item) => item.question.finnish)
    const failures: { message: string }[] = []
    const skipped: { questionId: string; reason: string }[] = []
    let savedCount = 0
    let skippedCount = 0

    // A repeat is dropped at save, so the first round may save fewer than asked. Top up
    // the shortfall with one more round, capped at two rounds.
    const MAX_ROUNDS = 2
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      const needed = input.count - savedCount
      if (needed <= 0) break

      const questions: TaxiExamQuestion[] = []
      for (let index = 0; index < needed; index += 1) {
        try {
          const question = await this.batchGenerator.generateQuestion(
            settings,
            input.sectionId,
            avoid,
            [],
          )
          questions.push(question)
          avoid.push(question.finnish)
        } catch (error) {
          failures.push({ message: error instanceof Error ? error.message : "Generation failed." })
        }
      }
      if (!questions.length) break

      const saved = await saveGeneratedQuestionsToBank(userId, input.difficulty, questions)
      savedCount += saved.savedCount
      skippedCount += saved.skippedCount
      skipped.push(...saved.skipped)
    }

    return { savedCount, requestedCount: input.count, skippedCount, skipped, failures }
  }
}

function toBankQuestion(row: {
  questionId: string
  difficulty: string
  acceptedAt: Date
  reviewedAt: Date | null
  question: unknown
}): BankQuestion {
  return {
    questionId: row.questionId,
    difficulty: row.difficulty as TaxiExamDifficulty,
    acceptedAt: row.acceptedAt.toISOString(),
    reviewedAt: row.reviewedAt ? row.reviewedAt.toISOString() : null,
    question: row.question as TaxiExamQuestion,
  }
}

/**
 * The question content the English help explains. Help is dropped when any of this
 * changes, so stale help is never served; the Finnish `rationale` is not part of it,
 * so correcting a rationale alone keeps the help.
 */
export function helpContentKey(question: TaxiExamQuestion): string {
  return JSON.stringify({
    finnish: question.finnish,
    learningObjective: question.learningObjective,
    correctOption: question.correctOption,
    options: question.options.map((option) => [option.id, option.finnish]),
  })
}

/**
 * Merge an edit into the stored question.
 *
 * A change to any help-relevant content (stem, learning objective, correct option, or
 * an option's Finnish text) drops all English help, so it is rebuilt on demand instead
 * of being served stale. A Finnish-rationale-only change keeps the help.
 */
export function mergeQuestionEdit(
  stored: TaxiExamQuestion,
  input: UpdateBankQuestionInput,
): TaxiExamQuestion {
  const merged: TaxiExamQuestion = { ...stored }
  if (input.learningObjective !== undefined) merged.learningObjective = input.learningObjective
  if (input.correctOption !== undefined) merged.correctOption = input.correctOption
  if (input.needsReview !== undefined) merged.needsReview = input.needsReview
  if (input.finnish !== undefined) merged.finnish = input.finnish

  if (input.options) {
    const editsById = new Map(input.options.map((option) => [option.id, option]))
    merged.options = stored.options.map((option) => {
      const edit = editsById.get(option.id)
      return edit ? { ...option, finnish: edit.finnish, rationale: edit.rationale } : option
    })
  }

  if (helpContentKey(stored) !== helpContentKey(merged)) {
    delete merged.translation
    merged.options = merged.options.map((option) => {
      const next = { ...option }
      delete next.translation
      return next
    })
  }

  return merged
}
