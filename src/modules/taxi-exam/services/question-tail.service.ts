import { and, eq, inArray, ne } from "drizzle-orm"
import { taxiExamQuestionTail } from "../../../core/database/schema.js"
import type { BankTx } from "./question-uniqueness.service.js"

/** How many trailing words of a stem the dedupe key keeps. */
export const TAIL_WORD_COUNT = 10

/**
 * The dedupe key for a question stem: its last ten words, joined with the spaces
 * removed and lowercased, so two stems that differ only in spacing or case collide.
 *
 * Punctuation and diacritics are kept on purpose — ä and a are different Finnish
 * words — and both the candidate and the stored key go through this one function,
 * so they always stay comparable.
 */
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

/** The set key for one scope, so a whole batch is checked against one in-memory set. */
export function tailKey(sectionId: string, difficulty: string, tail: string): string {
  return `${sectionId}\u0000${difficulty}\u0000${tail}`
}

/**
 * Every tail already taken in the given sections at one difficulty, as `tailKey`
 * strings. One query per save, and at ~50 questions per section and difficulty the
 * result stays small enough to compare in memory.
 */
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

/** The other question already holding this tail in the scope, or null. */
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

/** Record the tails of questions just saved to the bank. */
export async function recordTails(tx: BankTx, rows: TailRow[]): Promise<void> {
  if (!rows.length) return
  await tx.insert(taxiExamQuestionTail).values(rows)
}

/** Move one question's tail after an edit changed its stem or difficulty. */
export async function setTail(tx: BankTx, row: TailRow): Promise<void> {
  await tx
    .insert(taxiExamQuestionTail)
    .values(row)
    .onConflictDoUpdate({
      target: taxiExamQuestionTail.questionId,
      set: { difficulty: row.difficulty, tail: row.tail },
    })
}

/** Drop a question's tail, so deleting it frees the wording to be generated again. */
export async function forgetTail(tx: BankTx, questionId: string): Promise<void> {
  await tx.delete(taxiExamQuestionTail).where(eq(taxiExamQuestionTail.questionId, questionId))
}
