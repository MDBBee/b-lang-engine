import { createHash } from "node:crypto"
import type { Response } from "express"
import { keepAlive } from "../../core/http/keep-alive.js"
import { z } from "zod"
import { zodResponseFormat } from "openai/helpers/zod"
import { eq } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { lectures, tutorials, tutorialTranslations } from "../../core/database/schema.js"
import { splitMarkdownBlocks } from "../../core/markdown/blocks.js"
import { logDevelopmentEvent } from "../../core/logging.js"
import { describeModelFailure, isModelFailure, publicReason } from "../../core/llm/failure.js"
import { LLMClientFactory } from "../../core/llm/factory.js"
import { TRANSLATION_READINGS_RULE } from "../../core/llm/test-prompts.js"
import { apiKeyFor } from "../../core/llm/catalogue.js"
import { LLMError } from "../../core/llm/client.js"
import { translationModels, thinkingFor } from "../settings/service.js"
import type { ThinkingEffort } from "../settings/service.js"
import { verifyLectureAccess } from "../lectures/service.js"
import { canManageTutorial } from "./permissions.js"
import { TutorialError } from "./service.js"

export type TranslatedBlock = { source: string; logical: string; literal: string }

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

const BATCH_CHARACTERS = 1500

const MAX_BLOCKS_PER_BATCH = 12

const MAX_BATCH_TOKENS = 32000

function isBilingualBlock(source: string): boolean {
  const first = source.split("\n")[0] ?? ""
  if (first.trimStart().startsWith("|")) return /\|[^|]*\benglish\b[^|]*\|/i.test(first)
  if (first.startsWith("#")) return / \/ /.test(first)
  return false
}

function batchBlocks(
  blocks: { index: number; text: string }[],
): { index: number; text: string }[][] {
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

const BLOCK_FORMAT_VERSION = "3-list-line-breaks"

const contentHash = (content: string) =>
  createHash("sha256").update(`${BLOCK_FORMAT_VERSION}\n${content}`).digest("hex")

export type TranslationTarget = {
  tutorialId: string
  content: string
  hash: string
  stored: TranslatedBlock[] | null
}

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
    stored:
      existing && existing.contentHash === hash && !options.refresh
        ? (existing.blocks as TranslatedBlock[])
        : null,
  }
}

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
    keepAlive(res)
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

  const [model] = await translationModels(userId)
  const effort = await thinkingFor(userId, "translate")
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
    logical: "",
    literal: "",
  }))

  let batchFailed = false
  let failureReason = ""

  try {
    const translatable = sources
      .map((text, index) => ({ index, text }))
      .filter((entry) => !isBilingualBlock(entry.text))

    const skipped = sources
      .map((source, index) => ({ index, source }))
      .filter((entry) => isBilingualBlock(entry.source))
      .map((entry) => ({ index: entry.index, ...translated[entry.index]! }))
    if (skipped.length > 0) send("batch", { blocks: skipped })

    for (const batch of batchBlocks(translatable)) {
      let pending = batch
      let requestFailed = false

      for (let attempt = 0; attempt < 2 && pending.length > 0; attempt += 1) {
        let parsed: z.infer<typeof translationSchema>
        try {
          parsed = await translateBatch(pending, model, effort)
        } catch (error) {
          if (error instanceof LLMError && error.code === "QUOTA_EXCEEDED") throw error

          requestFailed = true
          failureReason = describeModelFailure(model, error).message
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
          if (!block) continue
          block.logical = entry.logical
          block.literal = entry.literal
          answered.add(entry.index)
          done.push({ index: entry.index, ...block })
        }

        if (done.length > 0) send("batch", { blocks: done })
        pending = pending.filter((item) => !answered.has(item.index))
      }

      if (pending.length > 0) {
        if (requestFailed) batchFailed = true
        const count = `${pending.length} ${pending.length === 1 ? "paragraph" : "paragraphs"}`
        send("warning", {
          message: requestFailed
            ? `${count} could not be translated: ${failureReason}`
            : `${count} could not be translated.`,
        })
      }
    }
  } catch (error) {
    const message = isModelFailure(error)
      ? describeModelFailure("The translation model", error).message
      : publicReason(error)
    const code = error instanceof TutorialError ? error.code : "TRANSLATION_FAILED"
    send("error", { message, code })
    res.end()
    return
  }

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

async function translateBatch(
  batch: { index: number; text: string }[],
  model: string,
  effort: ThinkingEffort,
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
        reasoning_effort: effort,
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
