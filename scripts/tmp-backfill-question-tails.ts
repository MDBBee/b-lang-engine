/**
 * Backfill taxi_exam_question_tail from the published bank rows, because the tail
 * normalization lives in JS. Run once after the migration:
 *   pnpm exec tsx scripts/tmp-backfill-question-tails.ts
 *
 * Idempotent: a row already recorded is left alone. Rows that collide are reported
 * rather than inserted, so the output doubles as an audit of the repeats the bank
 * already holds — the guard only stops new ones.
 */
import { eq } from "drizzle-orm"
import { db } from "../src/core/database/index.js"
import { taxiExamQuestionBank, taxiExamQuestionTail } from "../src/core/database/schema.js"
import { questionTail } from "../src/modules/taxi-exam/services/question-tail.service.js"
import type { TaxiExamQuestion } from "../src/modules/taxi-exam/questions.js"

const rows = await db.select({
  questionId: taxiExamQuestionBank.questionId,
  sectionId: taxiExamQuestionBank.sectionId,
  difficulty: taxiExamQuestionBank.difficulty,
  question: taxiExamQuestionBank.question,
})
  .from(taxiExamQuestionBank)
  .where(eq(taxiExamQuestionBank.status, "published"))

let inserted = 0
const collisions: string[] = []

for (const row of rows) {
  const tail = questionTail((row.question as TaxiExamQuestion).finnish)
  const done = await db.insert(taxiExamQuestionTail)
    .values({ sectionId: row.sectionId, difficulty: row.difficulty, questionId: row.questionId, tail })
    .onConflictDoNothing()
    .returning({ id: taxiExamQuestionTail.id })

  if (done.length) inserted += 1
  else collisions.push(`${row.sectionId}/${row.difficulty} ${row.questionId} :: ${tail}`)
}

console.log(`recorded ${inserted} tails from ${rows.length} published rows`)
if (collisions.length) {
  console.log(`\n${collisions.length} row(s) already covered or colliding on the same tail:`)
  for (const line of collisions) console.log(`  ${line}`)
}
process.exit(0)
