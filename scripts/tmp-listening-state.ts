/**
 * Read-only. Shows how many listening questions exist and how many already have a stored
 * recording, so the warm job can be checked against something real.
 *
 * Run: pnpm tsx scripts/tmp-listening-state.ts
 */
import { and, eq, isNotNull } from "drizzle-orm"
import { db } from "../src/core/database/index.js"
import { testQuestions, testSessions } from "../src/core/database/schema.js"

async function main() {
  const rows = await db
    .select({
      questionId: testQuestions.id,
      sessionId: testQuestions.sessionId,
      testName: testSessions.name,
      userId: testSessions.userId,
      sessionSubtest: testSessions.subtest,
      questionSubtest: testQuestions.subtest,
      audioKey: testQuestions.audioKey,
      passage: testQuestions.passage,
    })
    .from(testQuestions)
    .innerJoin(testSessions, eq(testSessions.id, testQuestions.sessionId))
    .where(and(isNotNull(testQuestions.passage)))

  const listening = rows.filter(
    (row) => (row.questionSubtest ?? row.sessionSubtest) === "listening" && row.passage?.trim(),
  )
  const withAudio = listening.filter((row) => row.audioKey)

  console.log(`\nlistening questions with a script: ${listening.length}`)
  console.log(`  of those, already recorded:      ${withAudio.length}`)
  console.log(`  not yet recorded:                ${listening.length - withAudio.length}\n`)

  const byTest = new Map<string, { name: string; userId: string; total: number; recorded: number }>()
  for (const row of listening) {
    const entry = byTest.get(row.sessionId) ?? {
      name: row.testName,
      userId: row.userId,
      total: 0,
      recorded: 0,
    }
    entry.total += 1
    if (row.audioKey) entry.recorded += 1
    byTest.set(row.sessionId, entry)
  }

  for (const [sessionId, entry] of byTest) {
    console.log(`  ${entry.recorded}/${entry.total} recorded — "${entry.name}" (${sessionId})`)
  }
  console.log()
}

void main()
