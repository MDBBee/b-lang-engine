import { and, eq, sql, inArray, ne } from "drizzle-orm"
import { db } from "../../../core/database/index.js"
import { taxiExamQuestionBank, taxiExamQuestionTail } from "../../../core/database/schema.js"
import { normalizeStem } from "./question-shaper.service.js"
import type { TaxiExamQuestion, TaxiExamSectionId } from "../questions.js"

export type BankTx = Parameters<Parameters<typeof db.transaction>[0]>[0]

export function stemKey(finnish: string): string {
  return normalizeStem(finnish)
}

export async function lockBank(tx: BankTx): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('taxi_exam_bank'))`)
}

export async function findBankDuplicate(
  tx: BankTx,
  key: string,
  excludeQuestionId?: string,
): Promise<{ questionId: string } | null> {
  const rows = await tx
    .select({
      questionId: taxiExamQuestionBank.questionId,
      question: taxiExamQuestionBank.question,
    })
    .from(taxiExamQuestionBank)
    .where(eq(taxiExamQuestionBank.status, "published"))

  const match = rows.find(
    (row) =>
      row.questionId !== excludeQuestionId &&
      stemKey((row.question as TaxiExamQuestion).finnish) === key,
  )
  return match ? { questionId: match.questionId } : null
}

export type DuplicateReport = {
  exactGroups: { key: string; questionIds: string[] }[]
}

export async function findDuplicateReport(sectionId?: TaxiExamSectionId): Promise<DuplicateReport> {
  const rows = await db
    .select({
      questionId: taxiExamQuestionBank.questionId,
      question: taxiExamQuestionBank.question,
    })
    .from(taxiExamQuestionBank)
    .where(
      sectionId
        ? and(
            eq(taxiExamQuestionBank.status, "published"),
            eq(taxiExamQuestionBank.sectionId, sectionId),
          )
        : eq(taxiExamQuestionBank.status, "published"),
    )

  const idsByKey = new Map<string, string[]>()
  for (const row of rows) {
    const key = stemKey((row.question as TaxiExamQuestion).finnish)
    idsByKey.set(key, [...(idsByKey.get(key) ?? []), row.questionId])
  }

  const exactGroups = [...idsByKey]
    .filter(([, ids]) => ids.length > 1)
    .map(([key, questionIds]) => ({ key, questionIds }))

  return { exactGroups }
}

export const TAIL_WORD_COUNT = 10

export function questionTail(finnish: string, wordCount = TAIL_WORD_COUNT): string {
  const words = finnish.normalize("NFKC").split(/\s+/u).filter(Boolean)
  return words.slice(-wordCount).join("").toLocaleLowerCase("fi-FI")
}

export type TailRow = {
  sectionId: string
  difficulty: string
  questionId: string
  tail: string
}

export function tailKey(sectionId: string, difficulty: string, tail: string): string {
  return `${sectionId}\u0000${difficulty}\u0000${tail}`
}

export async function takenTails(
  tx: BankTx,
  sectionIds: string[],
  difficulty: string,
): Promise<Set<string>> {
  if (!sectionIds.length) return new Set()
  const rows = await tx
    .select({
      sectionId: taxiExamQuestionTail.sectionId,
      tail: taxiExamQuestionTail.tail,
    })
    .from(taxiExamQuestionTail)
    .where(
      and(
        eq(taxiExamQuestionTail.difficulty, difficulty),
        inArray(taxiExamQuestionTail.sectionId, sectionIds),
      ),
    )
  return new Set(rows.map((row) => tailKey(row.sectionId, difficulty, row.tail)))
}

export async function findTailOwner(
  tx: BankTx,
  { sectionId, difficulty, tail, questionId }: TailRow,
): Promise<string | null> {
  const [row] = await tx
    .select({ questionId: taxiExamQuestionTail.questionId })
    .from(taxiExamQuestionTail)
    .where(
      and(
        eq(taxiExamQuestionTail.sectionId, sectionId),
        eq(taxiExamQuestionTail.difficulty, difficulty),
        eq(taxiExamQuestionTail.tail, tail),
        ne(taxiExamQuestionTail.questionId, questionId),
      ),
    )
    .limit(1)
  return row ? row.questionId : null
}

export async function recordTails(tx: BankTx, rows: TailRow[]): Promise<void> {
  if (!rows.length) return
  await tx.insert(taxiExamQuestionTail).values(rows)
}

export async function setTail(tx: BankTx, row: TailRow): Promise<void> {
  await tx
    .insert(taxiExamQuestionTail)
    .values(row)
    .onConflictDoUpdate({
      target: taxiExamQuestionTail.questionId,
      set: { difficulty: row.difficulty, tail: row.tail },
    })
}

export async function forgetTail(tx: BankTx, questionId: string): Promise<void> {
  await tx.delete(taxiExamQuestionTail).where(eq(taxiExamQuestionTail.questionId, questionId))
}
