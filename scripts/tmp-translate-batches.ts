/**
 * What a lesson's translation batches actually are, with no model call.
 *
 * Answers the only question a "length limit was reached" failure leaves open: was the
 * batch that overflowed one oversized block, or an ordinary batch whose model spent the
 * budget on something other than the answer? Mirrors `tutorials/translation.service.ts`
 * — its batching helpers are private, so they are repeated here rather than exported for
 * a diagnostic.
 *
 *   pnpm tsx scripts/tmp-translate-batches.ts <lectureId>
 */
import { eq } from "drizzle-orm"
import { db } from "../src/core/database/index.js"
import { tutorials } from "../src/core/database/schema.js"
import { splitMarkdownBlocks } from "../src/core/markdown/blocks.js"

const BATCH_CHARACTERS = 1500
const MAX_BLOCKS_PER_BATCH = 12

function isBilingualBlock(source: string): boolean {
  const first = source.split("\n")[0] ?? ""
  if (first.trimStart().startsWith("|")) return /\|[^|]*\benglish\b[^|]*\|/i.test(first)
  if (first.startsWith("#")) return / \/ /.test(first)
  return false
}

function batchBlocks(blocks: { index: number; text: string }[]) {
  const batches: { index: number; text: string }[][] = []
  let batch: { index: number; text: string }[] = []
  let size = 0
  blocks.forEach(({ index, text }) => {
    const full = size + text.length > BATCH_CHARACTERS || batch.length >= MAX_BLOCKS_PER_BATCH
    if (batch.length > 0 && full) {
      batches.push(batch)
      batch = []
      size = 0
    }
    batch.push({ index, text })
    size += text.length
  })
  if (batch.length > 0) batches.push(batch)
  return batches
}

const lectureId = process.argv[2]
if (!lectureId) throw new Error("usage: tmp-translate-batches.ts <lectureId>")

const [tutorial] = await db
  .select()
  .from(tutorials)
  .where(eq(tutorials.lectureId, lectureId))
  .limit(1)
if (!tutorial) throw new Error(`no tutorial for lecture ${lectureId}`)

const sources = splitMarkdownBlocks(tutorial.content)
const translatable = sources
  .map((text, index) => ({ index, text }))
  .filter((entry) => !isBilingualBlock(entry.text))

console.log(`content: ${tutorial.content.length} chars`)
console.log(`blocks: ${sources.length} (${translatable.length} translatable)`)
console.log("")

batchBlocks(translatable).forEach((batch, position) => {
  const chars = batch.reduce((sum, block) => sum + block.text.length, 0)
  const largest = Math.max(...batch.map((block) => block.text.length))
  console.log(`batch ${position + 1}: ${batch.length} block(s), ${chars} chars, largest ${largest}`)
  if (batch.length === 1 || largest > BATCH_CHARACTERS) {
    console.log(`  indexes ${batch.map((b) => b.index).join(",")}`)
    console.log(`  >>> ${batch[0]!.text.slice(0, 300).replace(/\n/g, " ⏎ ")}`)
  }
})

process.exit(0)
