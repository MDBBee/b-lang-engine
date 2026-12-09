/**
 * Where a translation batch's token budget actually goes.
 *
 * Runs one real request for one batch of a lesson and prints the usage breakdown, which
 * `core/logging.ts` redacts (its key matches "token"). The question it settles: a batch
 * that fails with "length limit was reached" at max_tokens 4000 — is the answer itself
 * that large, or is the model spending the budget on reasoning?
 *
 *   pnpm tsx scripts/tmp-translate-probe.ts <lectureId> <batchNumber>
 */
import { eq } from "drizzle-orm"
import { z } from "zod"
import { zodResponseFormat } from "openai/helpers/zod"
import { LengthFinishReasonError } from "openai/core/error"
import { db } from "../src/core/database/index.js"
import { tutorials } from "../src/core/database/schema.js"
import { splitMarkdownBlocks } from "../src/core/markdown/blocks.js"
import { LLMClientFactory } from "../src/core/llm/factory.js"
import { apiKeyFor } from "../src/core/llm/catalogue.js"
import { generationModels } from "../src/modules/settings/service.js"
import { user } from "../src/core/database/schema.js"

const schema = z.object({
  blocks: z
    .array(
      z.object({
        index: z.number().int(),
        logical: z.string().max(4000),
        literal: z.string().max(4000),
      }),
    )
    .min(1),
})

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
const batchNumber = Number(process.argv[3] ?? 2)
const maxTokens = Number(process.argv[4] ?? 4000)

const [tutorial] = await db
  .select()
  .from(tutorials)
  .where(eq(tutorials.lectureId, lectureId))
  .limit(1)
if (!tutorial) throw new Error(`no tutorial for lecture ${lectureId}`)

const [owner] = await db.select({ id: user.id }).from(user).where(eq(user.role, "admin")).limit(1)
const [model] = await generationModels(owner!.id, "taxi-exam")
console.log(`model: ${model}, max_tokens: ${maxTokens}`)

const translatable = splitMarkdownBlocks(tutorial.content)
  .map((text, index) => ({ index, text }))
  .filter((entry) => !isBilingualBlock(entry.text))
const batch = batchBlocks(translatable)[batchNumber - 1]!
console.log(
  `batch ${batchNumber}: ${batch.length} blocks, ${batch.reduce((s, b) => s + b.text.length, 0)} chars`,
)

const factory = LLMClientFactory.getInstance()
const client = factory.getClient(await apiKeyFor(model!))

try {
  const completion = await client.chat.completions.parse({
    model: model!,
    response_format: zodResponseFormat(schema, "tutorial_translation"),
    temperature: 0.2,
    max_tokens: maxTokens,
    messages: [
      {
        role: "system",
        // Verbatim from `translation.service.ts`. It has to be: a shorter prompt
        // provokes less reasoning, and reasoning is the whole of what this measures.
        content: [
          "You translate a Finnish lesson into English for someone learning Finnish.",
          "You are given numbered blocks of Markdown. For each block return two translations:",
          '- "literal": word for word, following the Finnish word order and keeping what the case',
          "  endings actually say, even where the English comes out clumsy. This is what shows the",
          "  learner how the sentence is built, so do not smooth it out.",
          '- "logical": the natural English a fluent speaker would use for the same meaning.',
          "",
          "Keep each block's Markdown exactly as it is: the same heading level, the same list",
          "markers, the same emphasis, the same table shape. Translate the text inside it only.",
          "Leave code inside fences untouched. Return every block you were given, under the index",
          "it was given, and translate only — add no notes, no commentary and no new facts.",
          "If a block has no Finnish to translate, repeat it unchanged in both fields.",
        ].join("\n"),
      },
      { role: "user", content: batch.map((b) => `[${b.index}]\n${b.text}`).join("\n\n") },
    ],
  })
  console.log("finish_reason:", completion.choices[0]?.finish_reason)
  console.log("usage:", JSON.stringify(completion.usage, null, 2))
  console.log("blocks returned:", completion.choices[0]?.message?.parsed?.blocks.length)
} catch (error) {
  console.log("threw:", (error as Error).constructor.name, "/ name:", (error as Error).name)
  console.log("instanceof LengthFinishReasonError:", error instanceof LengthFinishReasonError)
  console.log("message:", (error as Error).message)
}

process.exit(0)
