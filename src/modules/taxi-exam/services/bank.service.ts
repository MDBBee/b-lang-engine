import { and, asc, desc, eq, isNull, or, sql } from "drizzle-orm"
import { db } from "../../../core/database/index.js"
import { taxiExamQuestionBank } from "../../../core/database/schema.js"
import { TaxiExamError, TaxiExamSourceEvidenceError } from "../errors.js"
import { taxiExamModelRejection } from "../../../core/llm/catalogue.js"
import { generationModels, thinkingFor } from "../../settings/service.js"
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
import { saveGeneratedQuestionsToBank } from "./bank-exam.service.js"
import { generateQuestion } from "./batch-generator.service.js"
import { validateQuestion } from "./local-generation.service.js"
import { getSources, searchPassages, sectionSearchTerms } from "./knowledge-base.service.js"

export type BankQuestion = {
  questionId: string
  difficulty: TaxiExamDifficulty
  acceptedAt: string
  reviewedAt: string | null
  question: TaxiExamQuestion
}

function helpFromQuestion(
  questionId: string,
  question: TaxiExamQuestion,
): TaxiExamQuestionHelp | null {
  if (!question.translation) return null

  const options = question.options.flatMap((option) =>
    option.translation ? [{ optionId: option.id, ...option.translation }] : [],
  )
  if (options.length !== question.options.length) return null

  return { questionId, question: question.translation, options }
}

export async function sectionSources(sectionId: TaxiExamSectionId, focus = "") {
  const sources = await getSources(sectionId, focus, 1000)
  const passages = searchPassages(sources, sectionSearchTerms(sectionId, focus), { limit: 10 })
  return passages.map(({ source, text }) => ({
    path: source.path,
    title: source.title,
    url: source.url,
    type: source.type,
    text,
  }))
}

export async function listSectionQuestions(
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
    .orderBy(desc(taxiExamQuestionBank.acceptedAt), asc(taxiExamQuestionBank.questionId))
    .limit(page?.limit ?? Number.MAX_SAFE_INTEGER)
    .offset(page?.offset ?? 0)

  return rows.map((row) => toBankQuestion(row))
}

export async function getQuestionById(questionId: string): Promise<BankQuestion> {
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

export async function getQuestionByPosition(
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

export async function updateQuestion(
  questionId: string,
  input: UpdateBankQuestionInput,
): Promise<BankQuestion> {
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

    const parsed = taxiExamSavedQuestionSchema.safeParse(merged)
    if (!parsed.success) {
      throw new TaxiExamError(
        parsed.error.issues[0]?.message ?? "The edited question is not valid.",
        400,
        "VALIDATION_ERROR",
      )
    }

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

export async function questionHelp(
  questionId: string,
  userId: string,
): Promise<TaxiExamQuestionHelp> {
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

  const generated = await generateQuestionHelp(
    question,
    model,
    await thinkingFor(userId, "generate"),
  )
  const merged: TaxiExamQuestion = {
    ...question,
    translation: generated.question,
    options: question.options.map((option) => {
      const help = generated.options.find((item) => item.optionId === option.id)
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

export async function markReviewed(questionId: string): Promise<BankQuestion> {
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

export async function listPendingReview(sectionId?: TaxiExamSectionId, limit = 25) {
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

export async function markManyReviewed(questionIds: string[]) {
  const reviewed: string[] = []
  const failed: { questionId: string; error: string }[] = []
  for (const questionId of questionIds) {
    try {
      await markReviewed(questionId)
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

export async function findDuplicates(sectionId?: TaxiExamSectionId) {
  return findDuplicateReport(sectionId)
}

export async function deleteQuestion(questionId: string) {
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

export async function createQuestion(
  userId: string,
  sectionId: TaxiExamSectionId,
  difficulty: TaxiExamDifficulty,
  rawQuestion: unknown,
) {
  let question: TaxiExamQuestion
  try {
    question = await validateQuestion(sectionId, "", rawQuestion)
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

export async function generateQuestions(userId: string, input: GenerateBankQuestionsInput) {
  const [firstEligible] = input.model ? [input.model] : await generationModels(userId, "taxi-exam")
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

  const existing = await listSectionQuestions(input.sectionId)
  const avoid = existing.map((item) => item.question.finnish)
  const failures: { message: string }[] = []
  const skipped: { questionId: string; reason: string }[] = []
  let savedCount = 0
  let skippedCount = 0

  const effort = await thinkingFor(userId, "generate")
  const MAX_ROUNDS = 2
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const needed = input.count - savedCount
    if (needed <= 0) break

    const questions: TaxiExamQuestion[] = []
    for (let index = 0; index < needed; index += 1) {
      try {
        const question = await generateQuestion(settings, input.sectionId, avoid, [], effort)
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

export function helpContentKey(question: TaxiExamQuestion): string {
  return JSON.stringify({
    finnish: question.finnish,
    learningObjective: question.learningObjective,
    correctOption: question.correctOption,
    options: question.options.map((option) => [option.id, option.finnish]),
  })
}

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
