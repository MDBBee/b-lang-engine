/**
 * English translations of a lesson, one pair per markdown block.
 *
 * Blocks rather than whole documents because the student reads the English *under* the
 * Finnish it explains. Asking a model to translate the lesson in one piece would give no
 * way to line the two up again, so the lesson is split first and each block is translated
 * in place — the index is the alignment, and the view renders straight from this list
 * instead of re-splitting the markdown itself.
 *
 * Both renderings are produced together. A model asked for a block's English writes the
 * literal and the logical in the same breath, so generating one at a time would double
 * the cost for nothing; which of the two a student sees is a view choice.
 */
import { createHash } from "node:crypto"
import type { Response } from "express"
import { z } from "zod"
import { zodResponseFormat } from "openai/helpers/zod"
import { eq } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { tutorials, tutorialTranslations } from "../../core/database/schema.js"
import { LLMClientFactory } from "../../core/llm/factory.js"
import { apiKeyFor } from "../../core/llm/catalogue.js"
import { generationModels } from "../settings/service.js"
import { verifyLectureOwnership } from "../lectures/service.js"
import { TutorialError } from "./service.js"

export type TranslatedBlock = { source: string; logical: string; literal: string }

const translationSchema = z.object({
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

/**
 * Characters of Finnish per request. Two English renderings of the same text roughly
 * double it, and the JSON wrapper adds more, so this stays well under the token ceiling
 * below rather than close to it — a truncated batch costs the whole batch.
 *
 * Kept small on purpose now that batches stream: a student waits one batch for the first
 * English to appear, so halving the batch halves that wait. The cost is the system prompt
 * resent per call, a couple of hundred tokens, which is noise against the translation.
 */
const BATCH_CHARACTERS = 1500
const MAX_BATCH_TOKENS = 4000

/**
 * Split markdown on blank lines, keeping fenced code whole.
 *
 * Mirrors the splitter the lesson view already uses for pagination. It stays character
 * for character the same so a block here is the block a student sees; the view no longer
 * needs its own copy for translations, because it renders the `source` stored beside each
 * pair.
 */
export function splitMarkdownBlocks(content: string): string[] {
  const blocks: string[] = []
  let lines: string[] = []
  let insideFence = false

  for (const line of content.split("\n")) {
    if (/^\s*```/.test(line)) insideFence = !insideFence
    if (!insideFence && !line.trim()) {
      if (lines.length) blocks.push(lines.join("\n").trim())
      lines = []
    } else {
      lines.push(line)
    }
  }

  if (lines.length) blocks.push(lines.join("\n").trim())
  return blocks
}

/** Group blocks into requests, keeping each block's position for the alignment check. */
function batchBlocks(blocks: string[]): { index: number; text: string }[][] {
  const batches: { index: number; text: string }[][] = []
  let batch: { index: number; text: string }[] = []
  let size = 0

  blocks.forEach((text, index) => {
    // A single block over the budget still goes on its own rather than being cut.
    if (batch.length > 0 && size + text.length > BATCH_CHARACTERS) {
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

const contentHash = (content: string) => createHash("sha256").update(content).digest("hex")

export type TranslationTarget = {
  tutorialId: string
  content: string
  hash: string
  stored: TranslatedBlock[] | null
}

/**
 * Find the lesson and decide whether what is stored still describes it.
 *
 * Separate from the streaming below because everything here can fail *before* a byte of
 * the response is written — ownership, a missing lesson, no capable model — and those
 * must come back as ordinary JSON errors, not as an error event inside a stream the
 * client has already started reading.
 */
async function loadTarget(lectureId: string, userId: string): Promise<TranslationTarget> {
  const owned = await verifyLectureOwnership(userId, lectureId)
  if (!owned) throw new TutorialError("Lecture not found", "LECTURE_NOT_FOUND", 404)

  const [tutorial] = await db
    .select()
    .from(tutorials)
    .where(eq(tutorials.lectureId, lectureId))
    .limit(1)
  if (!tutorial) throw new TutorialError("Tutorial not found", "TUTORIAL_NOT_FOUND", 404)

  const hash = contentHash(tutorial.content)
  const [existing] = await db
    .select()
    .from(tutorialTranslations)
    .where(eq(tutorialTranslations.tutorialId, tutorial.id))
    .limit(1)

  return {
    tutorialId: tutorial.id,
    content: tutorial.content,
    hash,
    // A row whose hash has moved on describes the lesson as it used to be, so it counts
    // as nothing stored and the lesson is translated again.
    stored: existing && existing.contentHash === hash ? (existing.blocks as TranslatedBlock[]) : null,
  }
}

/**
 * Stream a lesson's translations, block by block, as each batch comes back.
 *
 * Already stored means one `batch` event and `done` — the row is read from Postgres and
 * sent whole, so switching between Logical, Literal and Both never costs a model call.
 *
 * The write to the database happens after the last batch and does **not** depend on the
 * student still being connected: `res.write` to a closed socket is a silent no-op, so a
 * student who navigates away mid-translation still comes back to a finished lesson rather
 * than paying for the same work twice.
 */
export async function streamTutorialTranslation(
  lectureId: string,
  userId: string,
  res: Response,
): Promise<void> {
  const target = await loadTarget(lectureId, userId)

  const openStream = () => {
    res.setHeader("Content-Type", "text/event-stream")
    res.setHeader("Cache-Control", "no-cache")
    res.setHeader("Connection", "keep-alive")
    res.flushHeaders()
  }
  const send = (event: string, payload: unknown) =>
    res.write(`event: ${event}
data: ${JSON.stringify(payload)}

`)

  if (target.stored) {
    openStream()
    send("meta", { total: target.stored.length, stored: true })
    send("batch", { blocks: target.stored.map((block, index) => ({ index, ...block })) })
    send("done", {})
    res.end()
    return
  }

  const sources = splitMarkdownBlocks(target.content)
  if (sources.length === 0) {
    throw new TutorialError("This lesson has nothing to translate.", "TUTORIAL_NO_CONTENT", 400)
  }

  // A json_schema response_format is required, and only the taxi-exam task pool is
  // verified for structured output — the tutorial pool is checked for streaming alone,
  // so a model fit to write the lesson may be unable to return this shape.
  const [model] = await generationModels(userId, "taxi-exam")
  if (!model) {
    throw new TutorialError(
      "No model in the catalogue can translate this lesson.",
      "NO_MODEL_AVAILABLE",
      409,
    )
  }

  openStream()
  send("meta", { total: sources.length, stored: false, model })

  const translated: TranslatedBlock[] = sources.map((source) => ({
    source,
    // Empty until its batch lands. The page renders a block with no pair as plain
    // Finnish, so a half-translated lesson reads correctly rather than showing gaps.
    logical: "",
    literal: "",
  }))

  try {
    // Sequential: the batches share one rate limit, and firing them together would turn a
    // long lesson into a burst of 429s that `executeWithRetry` then has to unwind.
    for (const batch of batchBlocks(sources)) {
      let pending = batch

      // Two passes. A model sometimes returns fewer blocks than it was given — measured
      // on a real lesson, where one paragraph of ordinary Finnish prose was dropped from
      // a twelve-block batch — and a dropped block means a paragraph the student is left
      // to read untranslated. Whatever came back short is asked for again on its own,
      // which is a far smaller request and reliably answered.
      for (let attempt = 0; attempt < 2 && pending.length > 0; attempt += 1) {
        const parsed = await translateBatch(pending, model)
        const answered = new Set<number>()
        const done: (TranslatedBlock & { index: number })[] = []

        for (const entry of parsed.blocks) {
          const block = translated[entry.index]
          // An index the model invented is dropped rather than shifting the rest along.
          if (!block) continue
          block.logical = entry.logical
          block.literal = entry.literal
          answered.add(entry.index)
          done.push({ index: entry.index, ...block })
        }

        if (done.length > 0) send("batch", { blocks: done })
        pending = pending.filter((item) => !answered.has(item.index))
      }

      // Still short after the retry: those blocks keep their empty pair and the lesson
      // shows them as plain Finnish rather than failing the whole translation.
      if (pending.length > 0) {
        send("warning", {
          message: `${pending.length} ${pending.length === 1 ? "paragraph" : "paragraphs"} could not be translated.`,
        })
      }
    }
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Could not translate this lesson."
    const code = error instanceof TutorialError ? error.code : "TRANSLATION_FAILED"
    send("error", { message, code })
    res.end()
    return
  }

  const row = { contentHash: target.hash, blocks: translated, model }
  const [existing] = await db
    .select({ id: tutorialTranslations.id })
    .from(tutorialTranslations)
    .where(eq(tutorialTranslations.tutorialId, target.tutorialId))
    .limit(1)

  await (existing
    ? db.update(tutorialTranslations).set(row).where(eq(tutorialTranslations.id, existing.id))
    : db.insert(tutorialTranslations).values({ tutorialId: target.tutorialId, ...row }))

  send("done", {})
  res.end()
}

/** One request: every block in the batch, translated twice, keyed back by index. */
async function translateBatch(
  batch: { index: number; text: string }[],
  model: string,
): Promise<z.infer<typeof translationSchema>> {
  const operation = "tutorial.translate_blocks"
  const factory = LLMClientFactory.getInstance()
  const client = factory.getClient(await apiKeyFor(model))

  const messages = [
    {
      role: "system" as const,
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
    {
      role: "user" as const,
      content: batch.map((block) => `[${block.index}]\n${block.text}`).join("\n\n"),
    },
  ]
  factory.logRequest({ model, operation, messages, temperature: 0.2, maxTokens: MAX_BATCH_TOKENS })

  const startedAt = Date.now()
  const completion = await factory.executeWithRetry(
    () =>
      client.chat.completions.parse({
        model,
        response_format: zodResponseFormat(translationSchema, "tutorial_translation"),
        temperature: 0.2,
        max_tokens: MAX_BATCH_TOKENS,
        messages,
      }),
    { model, operation },
  )

  const parsed = completion.choices[0]?.message?.parsed
  factory.logResponse({
    model: completion.model,
    operation,
    success: !!parsed,
    duration: Date.now() - startedAt,
    tokensUsed: completion.usage?.total_tokens,
  })
  if (!parsed) {
    throw new TutorialError(
      "The model could not translate this lesson. Please try again.",
      "TRANSLATION_FAILED",
      502,
    )
  }

  return parsed
}
