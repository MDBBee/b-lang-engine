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
import { lectures, tutorials, tutorialTranslations } from "../../core/database/schema.js"
import { splitMarkdownBlocks } from "../../core/markdown/blocks.js"
import { logDevelopmentEvent } from "../../core/logging.js"
import { LLMClientFactory } from "../../core/llm/factory.js"
import { TRANSLATION_READINGS_RULE } from "../../core/llm/prompts.js"
import { apiKeyFor } from "../../core/llm/catalogue.js"
import { LLMError } from "../../core/llm/client.js"
import { translationModels } from "../settings/service.js"
import { verifyLectureAccess } from "../lectures/service.js"
import { canManageTutorial } from "./permissions.js"
import { TutorialError } from "./service.js"

export type TranslatedBlock = { source: string; logical: string; literal: string }

/** `literal` before `logical`, and the order is load-bearing — see the rule's own note. */
const translationSchema = z.object({
  blocks: z
    .array(
      z.object({
        index: z.number().int(),
        literal: z.string().max(4000),
        logical: z.string().max(4000),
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

/**
 * Also cap a batch by block count.
 *
 * A dialogue turn is a few dozen characters, so the character budget alone packed twenty
 * of them into one request — well past the dozen-ish the two-pass retry below was
 * measured against. The more blocks in a request, the more the model drops, and dropped
 * blocks are what the retry has to unwind.
 */
const MAX_BLOCKS_PER_BATCH = 12

/**
 * Token ceiling for one batch — and it has to cover the model's *thinking*, not just its
 * answer.
 *
 * This was 4000, on the reasoning that two English renderings of 1500 characters sit well
 * under that. True of the answer alone, and still the wrong number: OpenRouter counts
 * reasoning tokens against `max_tokens`, and the models eligible for this task reason at
 * length — overwhelmingly so. Measured over four batches of one real lesson, sending the
 * system prompt below verbatim, which matters: a shortened prompt halves the reasoning and
 * so flatters the result.
 *
 *   | batch | blocks | answer | reasoning | total |
 *   | ----- | ------ | ------ | --------- | ----- |
 *   | 1     | 12     |   1018 |      4509 |  5527 |
 *   | 2     | 12     |   1026 |     11116 | 12142 |
 *   | 3     |  5     |    560 |       924 |  1484 |
 *   | 4     |  4     |    866 |      6858 |  7724 |
 *
 * So every twelve-block batch needed far more than 4000 and died with the SDK's
 * `LengthFinishReasonError` — *during* the reasoning, before a single block was emitted,
 * which is why the paragraphs came back absent rather than truncated. The batch that used
 * to succeed did so by luck, and the variance is the point: batch 2 has been measured at
 * both 6236 and 12142 tokens for identical input. A cap near the average is a coin flip.
 *
 * A ceiling is not a bill. The reasoning is charged whether or not the cap lets it finish,
 * so all 4000 ever bought was a failure that still cost money. 32000 is ~2.6x the worst
 * case seen, and every model this task may pick allows far more as its own completion
 * limit — 384k, 131k and 128k, checked with `scripts/tmp-model-output-caps.ts` — so the cap
 * cannot be refused for being too large. Re-measure with `scripts/tmp-translate-probe.ts`,
 * which prints the breakdown `core/logging.ts` redacts (its key matches "token").
 *
 * **The real waste is upstream of this number, and it is still open.** 11116 reasoning
 * tokens to produce 1026 tokens of translation is eleven parts thinking to one part
 * answer, on a task that is mechanical. Restricting the `translation` task to
 * non-reasoning models was tried on 2026-12-09 and reverted the same day: no free
 * OpenRouter model is both non-reasoning and JSON-schema capable, so the rule left
 * nothing able to translate. What remains available, and is **not** done: send
 * OpenRouter's `reasoning: { enabled: false }` on this call alone. Note two things first
 * — `exclude: true` is not it, since the tokens are billed and still count against
 * `max_tokens`; and a model whose `/models` entry says `reasoning.mandatory` answers 400
 * rather than complying, which every Muse variant does. Picking a non-reasoning model in
 * Settings is the other route, and `llm_models.declaredReasoning` is what shows which
 * those are.
 */
const MAX_BATCH_TOKENS = 32000

/**
 * Does this block already show its own English?
 *
 * The generated vocabulary table carries an English column and section headings are
 * written "Suomi / English", so a translation of either only repeats what is already on
 * screen — and spends credits to do it. Deliberately narrow: a Finnish-only table is
 * translated like any other block, and prose that merely happens to contain " / " is not
 * mistaken for a bilingual line.
 */
function isBilingualBlock(source: string): boolean {
  const first = source.split("\n")[0] ?? ""
  if (first.trimStart().startsWith("|")) return /\|[^|]*\benglish\b[^|]*\|/i.test(first)
  if (first.startsWith("#")) return / \/ /.test(first)
  return false
}

/** Group blocks into requests, keeping each block's position for the alignment check. */
function batchBlocks(
  blocks: { index: number; text: string }[],
): { index: number; text: string }[][] {
  const batches: { index: number; text: string }[][] = []
  let batch: { index: number; text: string }[] = []
  let size = 0

  blocks.forEach(({ index, text }) => {
    // A single block over the budget still goes on its own rather than being cut.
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

/**
 * Version of the block format, and part of the hash on purpose.
 *
 * A stored translation is one pair per block, found again by its `source` string. Change
 * how a lesson splits and those stored sources describe blocks that no longer exist, so
 * the English would quietly stop appearing rather than fail loudly. Bumping this marks
 * every stored translation stale instead: it costs one re-translation per lesson, and it
 * is the only way a lesson generated earlier picks up a new split without being edited.
 */
const BLOCK_FORMAT_VERSION = "3-list-line-breaks"

const contentHash = (content: string) =>
  createHash("sha256").update(`${BLOCK_FORMAT_VERSION}\n${content}`).digest("hex")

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
 * the response is written — access, a missing lesson, no capable model — and those
 * must come back as ordinary JSON errors, not as an error event inside a stream the
 * client has already started reading.
 *
 * `refresh` is the admin's way of picking up a change to the translation prompt: it
 * ignores what is stored and translates the lesson again, overwriting the row. It is
 * gated on `canManageTutorial` rather than on read access, because one lesson has one
 * stored translation shared by everyone who can see it — a recipient of a shared lecture
 * who refreshed would spend the lesson owner's credits and replace their English.
 */
async function loadTarget(
  lectureId: string,
  userId: string,
  options: { refresh: boolean; isAdmin: boolean },
): Promise<TranslationTarget> {
  if (options.refresh) {
    const [lecture] = await db.select().from(lectures).where(eq(lectures.id, lectureId)).limit(1)
    if (!lecture || !canManageTutorial(lecture, userId, options.isAdmin)) {
      throw new TutorialError("Lecture not found", "LECTURE_NOT_FOUND", 404)
    }
  } else {
    const accessible = await verifyLectureAccess(userId, lectureId)
    if (!accessible) throw new TutorialError("Lecture not found", "LECTURE_NOT_FOUND", 404)
  }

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
    stored:
      existing && existing.contentHash === hash && !options.refresh
        ? (existing.blocks as TranslatedBlock[])
        : null,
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
  options: { refresh?: boolean; isAdmin?: boolean } = {},
): Promise<void> {
  const target = await loadTarget(lectureId, userId, {
    refresh: options.refresh === true,
    isAdmin: options.isAdmin === true,
  })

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

  // The `translation` task's own pool, so this can be pointed at a different model from
  // question generation. A json_schema response_format is required, which is why the
  // tutorial pool (checked for streaming alone) will not do.
  const [model] = await translationModels(userId)
  if (!model) {
    throw new TutorialError(
      "No model in the catalogue can translate this lesson. Translation needs a model " +
        "that returns JSON schema; an admin can add one under Settings \u2192 LLM models.",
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

  // Did a whole request fail, as opposed to the model declining to return a block? The
  // two need telling apart at the end: see the save below.
  let batchFailed = false
  let failureReason = ""

  try {
    // Sequential: the batches share one rate limit, and firing them together would turn a
    // long lesson into a burst of 429s that `executeWithRetry` then has to unwind.
    // A bilingual block keeps its empty pair, which the page already renders as plain
    // Finnish. Skipping it here rather than hiding it in the view also keeps it out of
    // the retry set below, so it is never reported as a paragraph that failed.
    const translatable = sources
      .map((text, index) => ({ index, text }))
      .filter((entry) => !isBilingualBlock(entry.text))

    // Announce the skipped blocks before the first request. `meta.total` counts every
    // block, and the page counts what it has received, so leaving these out would park
    // the progress line short of the total forever. It also makes the live stream carry
    // the same blocks as a cached replay.
    const skipped = sources
      .map((source, index) => ({ index, source }))
      .filter((entry) => isBilingualBlock(entry.source))
      .map((entry) => ({ index: entry.index, ...translated[entry.index]! }))
    if (skipped.length > 0) send("batch", { blocks: skipped })

    for (const batch of batchBlocks(translatable)) {
      let pending = batch
      let requestFailed = false

      // Two passes. A model sometimes returns fewer blocks than it was given — measured
      // on a real lesson, where one paragraph of ordinary Finnish prose was dropped from
      // a twelve-block batch — and a dropped block means a paragraph the student is left
      // to read untranslated. Whatever came back short is asked for again on its own,
      // which is a far smaller request and reliably answered.
      for (let attempt = 0; attempt < 2 && pending.length > 0; attempt += 1) {
        let parsed: z.infer<typeof translationSchema>
        try {
          parsed = await translateBatch(pending, model)
        } catch (error) {
          // A batch that will not come back is this batch's loss, not the lesson's. It
          // used to be the lesson's: the throw escaped to the catch below, which ended
          // the stream, so every later batch went unasked and every earlier one was
          // thrown away unsaved. What a student saw was a lesson translated down to
          // wherever the first failure happened to land, with no way to tell that the
          // rest had never been attempted.
          //
          // An exhausted quota is the exception and still ends the run: every remaining
          // batch would be refused for the same reason, so carrying on would only trade
          // one honest message for a dozen silent gaps.
          if (error instanceof LLMError && error.code === "QUOTA_EXCEEDED") throw error

          requestFailed = true
          // Kept, because the provider's own words are the only thing that distinguishes
          // a withdrawn model from a rate limit — and `logDevelopmentEvent` says nothing
          // outside development, which is exactly where this matters.
          failureReason = error instanceof Error ? error.message : String(error)
          logDevelopmentEvent("tutorial.translate_batch_failed", {
            attempt,
            blocks: pending.length,
            error: failureReason,
          })
          continue
        }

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
        // Only a gap a *failed request* left makes the run unsaveable. A batch that threw
        // once and came back on the retry has lost nothing, so it must not condemn the
        // whole lesson to being re-translated on every visit.
        if (requestFailed) batchFailed = true
        const count = `${pending.length} ${pending.length === 1 ? "paragraph" : "paragraphs"}`
        send("warning", {
          // The reason is appended when there is one. Without it a withdrawn model and a
          // model that merely skipped a paragraph read identically, and CLAUDE.md's advice
          // — check the model before the code when a run fails — has nothing to act on.
          message: requestFailed
            ? `${count} could not be translated: ${failureReason}`
            : `${count} could not be translated.`,
        })
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not translate this lesson."
    const code = error instanceof TutorialError ? error.code : "TRANSLATION_FAILED"
    send("error", { message, code })
    res.end()
    return
  }

  // A translation is stored under a hash of the lesson's own content and found again by
  // it, so storing a run that failed part way would make those gaps permanent: the hash
  // would match for ever and the missing paragraphs would never be asked for again. A run
  // with a failed request is therefore shown to the student but not kept, and the next ask
  // translates the lesson properly. Blocks the model merely declined to return are a
  // different thing and *are* stored — a third ask would get the same answer, so
  // re-translating the whole lesson to chase them would charge for nothing.
  if (batchFailed) {
    send("done", { partial: true })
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
        "You are given numbered blocks of Markdown. For each block:",
        "",
        TRANSLATION_READINGS_RULE,
        "",
        "Keep each block's Markdown exactly as it is: the same heading level, the same list",
        "markers, the same emphasis, the same table shape. Translate the text inside it only.",
        "When a block is a list, keep every item on its own line with a line break between",
        "items, exactly as in the Finnish — never join list items onto one line.",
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
