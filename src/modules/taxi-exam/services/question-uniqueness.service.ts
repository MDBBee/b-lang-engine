import { and, eq, sql } from "drizzle-orm"
import { db } from "../../../core/database/index.js"
import { taxiExamQuestionBank } from "../../../core/database/schema.js"
import { normalizeStem } from "./question-shaper.service.js"
import type { TaxiExamQuestion, TaxiExamSectionId } from "../questions.js"

/** A transaction handle, as handed to the callback of `db.transaction`. */
export type BankTx = Parameters<Parameters<typeof db.transaction>[0]>[0]

/**
 * Normalize a question stem into the key the duplicate guard compares on. Diacritics
 * are kept deliberately: ä and a are different Finnish words (sade / säde).
 */
export function stemKey(finnish: string): string {
  return normalizeStem(finnish)
}

/**
 * Lock the whole bank for the current transaction, so concurrent saves and edits
 * serialise through the duplicate guard. A single global lock is fine at this write
 * volume and closes the gap where the edit path took no lock at all.
 */
export async function lockBank(tx: BankTx): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('taxi_exam_bank'))`)
}

/**
 * The published question whose stem matches `key` anywhere in the bank — across every
 * section and difficulty — or null. An edit passes its own id to exclude itself.
 */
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

/**
 * Audit the bank for exact repeats: published questions sharing a stem key, across the
 * whole bank or within one section. Read-only.
 *
 * Paraphrases are not reported. The guard against them is the question tail
 * (`question-tail.service.ts`), which is enforced by a unique index per section and
 * difficulty, so a collision cannot be saved in the first place.
 */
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
