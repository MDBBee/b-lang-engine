/**
 * What a lesson's stored literal and logical English actually say, side by side.
 *
 * The complaint this answers: the two readings come back almost identical, so "literal"
 * tells the learner nothing about how the Finnish is built. Reads the stored row only —
 * no model call, no credits — so it is the baseline to compare a prompt change against.
 *
 *   pnpm tsx scripts/tmp-translate-pairs.ts <lectureId> [howMany]
 */
import { eq } from "drizzle-orm"
import { db } from "../src/core/database/index.js"
import { tutorials, tutorialTranslations } from "../src/core/database/schema.js"

const lectureId = process.argv[2]!
const howMany = Number(process.argv[3] ?? 8)

const [tutorial] = await db
  .select({ id: tutorials.id })
  .from(tutorials)
  .where(eq(tutorials.lectureId, lectureId))
  .limit(1)
if (!tutorial) throw new Error(`no tutorial for lecture ${lectureId}`)

const [row] = await db
  .select()
  .from(tutorialTranslations)
  .where(eq(tutorialTranslations.tutorialId, tutorial.id))
  .limit(1)
if (!row) throw new Error("no stored translation — press Translation in the app first")

const blocks = row.blocks as { source: string; logical: string; literal: string }[]
console.log(`model: ${row.model}`)
console.log(`blocks: ${blocks.length}\n`)

const same = (a: string, b: string) =>
  a.replace(/\s+/g, " ").trim().toLowerCase() === b.replace(/\s+/g, " ").trim().toLowerCase()

let identical = 0
for (const block of blocks) {
  if (block.logical && block.literal && same(block.logical, block.literal)) identical += 1
}
console.log(`identical pairs: ${identical} of ${blocks.length}\n`)

for (const block of blocks.filter((b) => b.logical || b.literal).slice(0, howMany)) {
  console.log("─".repeat(78))
  console.log(`FI      ${block.source.replace(/\n/g, "\n        ")}`)
  console.log(`LITERAL ${block.literal.replace(/\n/g, "\n        ")}`)
  console.log(`LOGICAL ${block.logical.replace(/\n/g, "\n        ")}`)
}

process.exit(0)
