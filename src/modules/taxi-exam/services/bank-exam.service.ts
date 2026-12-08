import { and, count, desc, eq, inArray } from "drizzle-orm"
import { db } from "../../../core/database/index.js"
import { lockBank, stemKey } from "./question-uniqueness.service.js"
import { questionTail, recordTails, tailKey, takenTails } from "./question-tail.service.js"
import { taxiExamQuestionBank, taxiExamSets } from "../../../core/database/schema.js"
import type { TaxiExamDifficulty, TaxiExamQuestion, TaxiExamSectionId } from "../questions.js"
import { TAXI_EXAM_SECTIONS } from "../questions.js"
import { resolveSectionCounts } from "./allocation.service.js"
import { TaxiExamError } from "../errors.js"
import { latestAttemptForSet, shuffle } from "./attempt-rows.js"
import { startTaxiExamAttempt } from "./attempt.service.js"

export async function saveGeneratedQuestionsToBank(
  userId: string,
  difficulty: TaxiExamDifficulty,
  questions: TaxiExamQuestion[],
) {
  return db.transaction(async (tx) => {
    await lockBank(tx)
    const existingIdRows = await tx
      .select({ questionId: taxiExamQuestionBank.questionId })
      .from(taxiExamQuestionBank)
      .where(
        inArray(
          taxiExamQuestionBank.questionId,
          questions.map((question) => question.id),
        ),
      )
    const existingIds = new Set(existingIdRows.map((row) => row.questionId))
    // Whole-bank scope: a repeat is keyed on the stem alone, across every section and
    // difficulty, so the same question as "hard" in another section is still a repeat.
    const existingRows = await tx
      .select({ question: taxiExamQuestionBank.question })
      .from(taxiExamQuestionBank)
      .where(eq(taxiExamQuestionBank.status, "published"))
    const existingStems = new Set(
      existingRows.map((row) => stemKey((row.question as TaxiExamQuestion).finnish)),
    )

    // Tail guard: the last ten words of the stem, scoped to section + difficulty, so a
    // question that ends the same way as one already saved at this difficulty is a repeat.
    // Cheap enough to run on every save, and the same tail is still allowed as "hard".
    const taken = await takenTails(
      tx,
      [...new Set(questions.map((question) => question.topic))],
      difficulty,
    )

    // A repeat must not discard the whole batch, so duplicates are skipped and reported.
    const seenStems = new Set<string>()
    const toInsert: { question: TaxiExamQuestion; tail: string }[] = []
    const skipped: {
      questionId: string
      reason: "already_saved" | "duplicate_in_bank" | "duplicate_in_batch" | "duplicate_tail"
    }[] = []
    for (const question of questions) {
      if (existingIds.has(question.id)) {
        skipped.push({ questionId: question.id, reason: "already_saved" })
        continue
      }
      const key = stemKey(question.finnish)
      if (existingStems.has(key)) {
        skipped.push({ questionId: question.id, reason: "duplicate_in_bank" })
        continue
      }
      if (seenStems.has(key)) {
        skipped.push({ questionId: question.id, reason: "duplicate_in_batch" })
        continue
      }
      // Checked against the same set the accepted questions are added to, so a repeat
      // inside this batch is caught as well as one already in the bank.
      const tail = questionTail(question.finnish)
      const scope = tailKey(question.topic, difficulty, tail)
      if (taken.has(scope)) {
        skipped.push({ questionId: question.id, reason: "duplicate_tail" })
        continue
      }
      seenStems.add(key)
      taken.add(scope)
      toInsert.push({ question, tail })
    }

    const acceptedAt = new Date()
    if (toInsert.length) {
      await tx.insert(taxiExamQuestionBank).values(
        toInsert.map(({ question }) => ({
          sectionId: question.topic,
          difficulty,
          questionId: question.id,
          question,
          stemKey: stemKey(question.finnish),
          sourceSetId: null,
          sourceQuestionId: question.id,
          createdBy: userId,
          acceptedAt,
        })),
      )
      await recordTails(
        tx,
        toInsert.map(({ question, tail }) => ({
          sectionId: question.topic,
          difficulty,
          questionId: question.id,
          tail,
        })),
      )
    }

    return {
      savedCount: toInsert.length,
      requestedCount: questions.length,
      skippedCount: skipped.length,
      skipped,
    }
  })
}

export async function getTaxiExamBankSections() {
  const counts = await db
    .select({
      sectionId: taxiExamQuestionBank.sectionId,
      questionCount: count(),
    })
    .from(taxiExamQuestionBank)
    .where(eq(taxiExamQuestionBank.status, "published"))
    .groupBy(taxiExamQuestionBank.sectionId)
  const countBySection = new Map(counts.map((item) => [item.sectionId, item.questionCount]))
  return TAXI_EXAM_SECTIONS.map((section) => ({
    ...section,
    availableQuestions: countBySection.get(section.id) ?? 0,
  }))
}

/** Approved questions per section, split by difficulty, so an exam can be sized. */

export async function getTaxiExamBankAvailability() {
  const rows = await db
    .select({
      sectionId: taxiExamQuestionBank.sectionId,
      difficulty: taxiExamQuestionBank.difficulty,
      questionCount: count(),
    })
    .from(taxiExamQuestionBank)
    .where(eq(taxiExamQuestionBank.status, "published"))
    .groupBy(taxiExamQuestionBank.sectionId, taxiExamQuestionBank.difficulty)

  const bySection = new Map<string, { total: number; normal: number; hard: number }>()
  for (const row of rows) {
    const entry = bySection.get(row.sectionId) ?? { total: 0, normal: 0, hard: 0 }
    entry.total += row.questionCount
    if (row.difficulty === "hard") entry.hard += row.questionCount
    else entry.normal += row.questionCount
    bySection.set(row.sectionId, entry)
  }

  return TAXI_EXAM_SECTIONS.map((section) => {
    const entry = bySection.get(section.id) ?? { total: 0, normal: 0, hard: 0 }
    return {
      ...section,
      availableQuestions: entry.total,
      byDifficulty: { normal: entry.normal, hard: entry.hard },
      hasQuestions: entry.total > 0,
    }
  })
}

export async function createBankSectionAttempt(
  sectionId: TaxiExamSectionId,
  userId: string,
  timeLimitMinutes: number,
) {
  const section = TAXI_EXAM_SECTIONS.find((item) => item.id === sectionId)
  if (!section) throw new TaxiExamError("Taxi exam section not found.", 404, "SECTION_NOT_FOUND")

  const previousSets = await db
    .select()
    .from(taxiExamSets)
    .where(and(eq(taxiExamSets.userId, userId), eq(taxiExamSets.bankSectionId, sectionId)))
    .orderBy(desc(taxiExamSets.createdAt))
  for (const previous of previousSets) {
    const attempt = await latestAttemptForSet(previous.id, userId)
    if (attempt?.status === "in_progress") {
      return {
        set: previous,
        attempt: await startTaxiExamAttempt(previous.id, userId, timeLimitMinutes),
      }
    }
  }

  const bankRows = await db
    .select({ question: taxiExamQuestionBank.question })
    .from(taxiExamQuestionBank)
    .where(
      and(
        eq(taxiExamQuestionBank.sectionId, sectionId),
        eq(taxiExamQuestionBank.status, "published"),
      ),
    )
    .orderBy(desc(taxiExamQuestionBank.acceptedAt))
    .limit(section.examQuestions * 3)
  if (!bankRows.length) {
    throw new TaxiExamError(
      "There are no approved questions in this section yet.",
      409,
      "QUESTION_BANK_EMPTY",
    )
  }

  const available = bankRows.map((row) => row.question as TaxiExamQuestion)
  shuffle(available)
  const questions = available.slice(0, section.examQuestions)
  const [set] = await db
    .insert(taxiExamSets)
    .values({
      userId,
      title: `Taxi practice · ${section.title}`,
      difficulty: "normal",
      provider: "question_bank",
      model: "question-bank",
      questionCount: questions.length,
      customPrompt: null,
      status: "ready",
      questions,
      duplicateWarnings: [],
      semanticDuplicateCheck: true,
      generationStatus: "complete",
      bankSectionId: sectionId,
    })
    .returning()

  const attempt = await startTaxiExamAttempt(set.id, userId, timeLimitMinutes)
  return { set, attempt }
}

/**
 * Build an exam of the requested shape from the approved bank questions.
 * Returns the shortfall when the bank cannot cover the request, so the user
 * decides whether to start a smaller exam.
 */

export async function createBankExam(
  userId: string,
  input: {
    totalQuestions: number
    sectionCounts?: Partial<Record<TaxiExamSectionId, number>>
    difficulty: "any" | "normal" | "hard"
    timeLimitMinutes: number
    allowPartial: boolean
  },
) {
  const counts = resolveSectionCounts(input.totalQuestions, input.sectionCounts)
  const availability = await getTaxiExamBankAvailability()
  const availableBySection = new Map(availability.map((section) => [section.id, section]))

  const shortfall: {
    sectionId: TaxiExamSectionId
    title: string
    needed: number
    available: number
  }[] = []
  for (const section of TAXI_EXAM_SECTIONS) {
    const needed = counts[section.id]
    if (!needed) continue
    const bank = availableBySection.get(section.id)
    const usable =
      input.difficulty === "any"
        ? (bank?.availableQuestions ?? 0)
        : (bank?.byDifficulty[input.difficulty] ?? 0)
    if (usable < needed) {
      shortfall.push({ sectionId: section.id, title: section.title, needed, available: usable })
    }
  }

  if (shortfall.length && !input.allowPartial) {
    return { ok: false as const, shortfall, requestedTotal: input.totalQuestions }
  }

  const questions: TaxiExamQuestion[] = []
  for (const section of TAXI_EXAM_SECTIONS) {
    const needed = counts[section.id]
    if (!needed) continue
    const conditions = [
      eq(taxiExamQuestionBank.sectionId, section.id),
      eq(taxiExamQuestionBank.status, "published"),
    ]
    if (input.difficulty !== "any") {
      conditions.push(eq(taxiExamQuestionBank.difficulty, input.difficulty))
    }
    const rows = await db
      .select({ question: taxiExamQuestionBank.question })
      .from(taxiExamQuestionBank)
      .where(and(...conditions))
      .orderBy(desc(taxiExamQuestionBank.acceptedAt))
    const pool = rows.map((row) => row.question as TaxiExamQuestion)
    shuffle(pool)
    questions.push(...pool.slice(0, needed))
  }

  if (!questions.length) {
    throw new TaxiExamError(
      "There are no approved questions in the bank yet.",
      409,
      "QUESTION_BANK_EMPTY",
    )
  }

  const [set] = await db
    .insert(taxiExamSets)
    .values({
      userId,
      title: `Taxi practice · ${questions.length} questions`,
      difficulty: input.difficulty === "hard" ? "hard" : "normal",
      provider: "question_bank",
      model: "question-bank",
      questionCount: questions.length,
      customPrompt: null,
      status: "ready",
      questions,
      duplicateWarnings: [],
      semanticDuplicateCheck: true,
      generationStatus: "complete",
      bankSectionId: null,
    })
    .returning()

  const attempt = await startTaxiExamAttempt(set.id, userId, input.timeLimitMinutes)
  return { ok: true as const, set, attempt, requestedTotal: input.totalQuestions }
}
