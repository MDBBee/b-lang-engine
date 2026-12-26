import { and, eq, inArray, ne } from "drizzle-orm"
import { taxiExamQuestionTail } from "../../../core/database/schema.js"
import type { BankTx } from "./question-uniqueness.service.js"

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
