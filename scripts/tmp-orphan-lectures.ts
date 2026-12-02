/** Read-only. Lectures with no tutorial, and whether they have any source material. */
import { eq, sql } from "drizzle-orm"
import { db } from "../src/core/database/index.js"
import { lectures, tutorials, lectureFiles, user } from "../src/core/database/schema.js"

const rows = await db
  .select({
    id: lectures.id,
    name: lectures.name,
    source: lectures.source,
    scenario: lectures.scenario,
    createdAt: lectures.createdAt,
    userId: lectures.userId,
    tutorialId: tutorials.id,
    tutorialChars: sql<number>`coalesce(length(${tutorials.content}), 0)::int`,
  })
  .from(lectures)
  .leftJoin(tutorials, eq(tutorials.lectureId, lectures.id))
  .orderBy(lectures.createdAt)

const people = await db.select({ id: user.id, email: user.email }).from(user)
const emailOf = (id: string) => people.find((p) => p.id === id)?.email ?? id.slice(0, 8)

console.log(`\n${rows.length} lecture(s):\n`)
for (const row of rows) {
  const [files] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(lectureFiles)
    .where(eq(lectureFiles.lectureId, row.id))

  const state = !row.tutorialId
    ? "NO TUTORIAL"
    : row.tutorialChars === 0
      ? "EMPTY TUTORIAL"
      : `${row.tutorialChars} chars`

  console.log(
    `  ${row.createdAt.toISOString().slice(0, 16)}  ${state.padEnd(14)} files=${files?.n ?? 0}  ${row.source.padEnd(8)} "${row.name}"  ${emailOf(row.userId)}`,
  )
}

const noTutorial = rows.filter((r) => !r.tutorialId).length
const emptyTutorial = rows.filter((r) => r.tutorialId && r.tutorialChars === 0).length
console.log(`\n  no tutorial row:    ${noTutorial}`)
console.log(`  empty tutorial row: ${emptyTutorial}`)
process.exit(0)
