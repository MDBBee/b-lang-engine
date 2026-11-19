/**
 * Backfill taxi_exam_question_bank.stem_key from each row's question JSON, because the
 * normalization lives in JS. Idempotent: it recomputes and writes the key for every
 * published row. Run after Migration A: pnpm exec tsx scripts/tmp-backfill-stem-key.ts
 */
import { eq } from "drizzle-orm"
import { db } from "../src/core/database/index.js"
import { taxiExamQuestionBank } from "../src/core/database/schema.js"
import { stemKey } from "../src/modules/taxi-exam/services/question-uniqueness.service.js"
import type { TaxiExamQuestion } from "../src/modules/taxi-exam/questions.js"

const rows = await db.select({
  questionId: taxiExamQuestionBank.questionId,
  question: taxiExamQuestionBank.question,
})
  .from(taxiExamQuestionBank)
  .where(eq(taxiExamQuestionBank.status, "published"))

let updated = 0
for (const row of rows) {
  const key = stemKey((row.question as TaxiExamQuestion).finnish)
  await db.update(taxiExamQuestionBank)
    .set({ stemKey: key })
    .where(eq(taxiExamQuestionBank.questionId, row.questionId))
  updated += 1
}

console.log(`backfilled stem_key on ${updated} published rows`)
process.exit(0)
