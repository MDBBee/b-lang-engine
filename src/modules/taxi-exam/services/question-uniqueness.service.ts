import { and, eq, sql } from "drizzle-orm"
import { db } from "../../../core/database/index.js"
import { taxiExamQuestionBank } from "../../../core/database/schema.js"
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
