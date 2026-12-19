import { eq } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { lectures, lectureFiles, lectureImages, tutorials } from "../../core/database/schema.js"
import { createLLMClient, LLMError } from "../../core/llm/client.js"
import { logDevelopmentEvent, logLLMResponse } from "../../core/logging.js"
import { isRateLimitError } from "../../core/llm/models.js"
import { apiKeyFor } from "../../core/llm/catalogue.js"
import {
  buildScenarioLectureSystemPrompt,
  buildScenarioLectureUserPrompt,
  studentGuidanceBlock,
  scenarioLectureMaxTokens,
} from "../../core/llm/prompts.js"
import { generationModels } from "../settings/service.js"
import { enqueueJob } from "../../core/jobs/queue.js"
import { assertWithinLimit, recordUsage } from "../limits/service.js"
import {
  MAX_SCENARIO_PAGES,
  MIN_SCENARIO_PAGES,
  difficultyGuidance,
  scenarioBrief,
  scenarioLabel,
} from "../lectures/scenarios.js"
import type { Response } from "express"
import * as runs from "./runs.js"
import type { RegenerateTutorialInput } from "./validation.js"
import { verifyLectureAccess } from "../lectures/service.js"
import { buildTaxiLectureRequest } from "../taxi-exam/services/lecture.service.js"
import { canManageTutorial } from "./permissions.js"

/** The live generation for this lecture, if the student who owns it has one running. */
export function liveRun(lectureId: string, userId: string) {
  return runs.getRun(lectureId, userId)
}

/** Opens an SSE response on an existing run: its checkpoint, then the events that follow. */
export const attachToRun = runs.attach

/** Stops the live generation for this lecture. False when there was none. */
export const cancelRun = runs.cancelRun

export class TutorialError extends Error {
  constructor(
    message: string,
    public code: string,
    public status: number = 400,
  ) {
    super(message)
    this.name = "TutorialError"
  }
}

const MAX_INPUT_TOKENS = 100000

export async function getTutorial(lectureId: string, userId: string) {
  const accessible = await verifyLectureAccess(userId, lectureId)
  if (!accessible) return null

  const [tutorial] = await db
    .select()
    .from(tutorials)
    .where(eq(tutorials.lectureId, lectureId))
    .limit(1)

  return tutorial || null
}

export async function updateTutorialContent(
  lectureId: string,
  userId: string,
  content: string,
  isAdmin = false,
) {
  const [lecture] = await db.select().from(lectures).where(eq(lectures.id, lectureId)).limit(1)
  if (!lecture || !canManageTutorial(lecture, userId, isAdmin)) {
    throw new TutorialError("Lecture not found", "LECTURE_NOT_FOUND", 404)
  }

  const [existing] = await db
    .select()
    .from(tutorials)
    .where(eq(tutorials.lectureId, lectureId))
    .limit(1)

  if (!existing) throw new TutorialError("Tutorial not found", "TUTORIAL_NOT_FOUND", 404)

  const [updated] = await db
    .update(tutorials)
    .set({ content, generatedAt: new Date() })
    .where(eq(tutorials.lectureId, lectureId))
    .returning()

  return updated
}

export async function collectLectureContent(lectureId: string): Promise<{
  lectureName: string
  extractedText: string[]
  imageDescriptions: Array<{ ocrText: string | null; visionDescription: string | null }>
}> {
  const [lecture] = await db.select().from(lectures).where(eq(lectures.id, lectureId)).limit(1)

  if (!lecture) throw new TutorialError("Lecture not found", "LECTURE_NOT_FOUND", 404)

  const files = await db.select().from(lectureFiles).where(eq(lectureFiles.lectureId, lectureId))

  if (files.length === 0) {
    throw new TutorialError("No files in lecture", "TUTORIAL_NO_FILES", 400)
  }

  const incomplete = files.filter((f) => f.extractionStatus !== "completed")
  if (incomplete.length > 0) {
    throw new TutorialError("Some files are still being extracted", "TUTORIAL_EXTRACTION_PENDING")
  }

  const extractedText = files
    .map((f) => f.extractedText)
    .filter((t): t is string => t !== null && t.length > 0)

  if (extractedText.length === 0) {
    throw new TutorialError("No extracted text available", "TUTORIAL_NO_CONTENT")
  }

  const imageDescriptions: Array<{ ocrText: string | null; visionDescription: string | null }> = []
  for (const file of files) {
    const images = await db
      .select()
      .from(lectureImages)
      .where(eq(lectureImages.lectureFileId, file.id))
    imageDescriptions.push(...images)
  }

  return {
    lectureName: lecture.name,
    extractedText,
    imageDescriptions,
  }
}

export function buildTutorialPrompt(content: {
  lectureName: string
  extractedText: string[]
  imageDescriptions: Array<{ ocrText: string | null; visionDescription: string | null }>
}): string {
  const parts = [
    `Lecture: ${content.lectureName}`,
    "",
    "=== EXTRACTED CONTENT ===",
    ...content.extractedText,
  ]

  if (content.imageDescriptions.length > 0) {
    parts.push("", "=== IMAGE DESCRIPTION ===")
    for (const img of content.imageDescriptions) {
      if (img.ocrText) parts.push(`OCR: ${img.ocrText}`)
      if (img.visionDescription) parts.push(`Description: ${img.visionDescription}`)
      parts.push("---")
    }
  }

  return parts.join("\n")
}

/**
 * The lesson is written in Finnish, and English arrives only if the student asks for it.
 *
 * This prompt used to end "keep headings, explanations and any vocabulary glossary in
 * English", which produced an English lesson quoting Finnish — the opposite of what the
 * Translation control exists for. Two things stay bilingual on purpose, because
 * `translation.service.ts#isBilingualBlock` keys on them to avoid paying to translate
 * what is already on screen: a heading containing " / ", and a vocabulary table whose
 * header row names an English column. Changing either shape silently doubles translation
 * cost, so keep them.
 *
 * The section list mirrors `buildScenarioLectureSystemPrompt`, which was already the
 * better prompt of the two; the difference is that this one summarises uploaded material
 * instead of inventing a situation.
 */
const uploadSystemPrompt = (levelGuidance: string) =>
  `You are a Finnish language tutor. You turn uploaded study material into one complete, self-contained lesson for an adult learning Finnish while living in Finland.

=== LANGUAGE ===
- Write the lesson in Finnish. Headings, explanations, grammar notes and exercise instructions are all Finnish.
- Do NOT translate Finnish sentences inline. A student who wants English presses Translation on the lesson, which adds it under each block, so an inline translation is duplicated clutter.
- Two exceptions, both required: every section heading is written "Suomi / English" (the Finnish name, a slash, the English name), and the vocabulary table keeps its English column. Nothing else carries English.

=== OUTPUT ===
- Markdown only. No preamble, no sign-off, no commentary about the task itself.
- Begin with a single "# " title line, taken from the material's own topic, and put nothing above it.
- Never output JSON, YAML, or code fences around the whole lesson.
- Preserve any table that appears in the source material.

=== USE THE MATERIAL ===
- Build the lesson from the extracted content in the user message. Do not drift into unrelated topics.
- Quote the source's own Finnish sentences, names, numbers and places rather than inventing parallel ones. The student recognises this page.
- If the material is a dialogue, keep the speakers and their names.

=== REQUIRED SECTIONS, IN THIS ORDER ===
1. "## Tavoitteet / Objectives" — 3-5 bullets saying what the student will be able to do.
2. "## Teksti / The text" — the source's Finnish text, tidied into readable markdown. For a dialogue put each turn as "**Nimi:** Finnish line", one turn per paragraph.
3. "## Sanasto / Vocabulary" — a markdown table with the columns | Suomi | English | Huom. |, holding 12-25 words and expressions the text actually uses. The Huom. column must say something useful on every row — the case the word takes here, the verb type, a consonant-gradation warning, or a register note. Never leave it empty or a dash.
4. "## Rakenteet / Structures" — 2-4 grammar points this material needs. Explain each in Finnish, then give 2-3 Finnish examples drawn from or modelled on the text.
5. "## Fraasit / Useful phrases" — 6-12 ready-made Finnish phrases from the material, each with a short Finnish note on when it is used.
6. "## Harjoitukset / Practice" — 4-8 exercises mixing fill-in-the-blank, matching and short free answers, all instructions in Finnish. Put the answers under a final "### Vastaukset / Answers" heading.
7. "## Kulttuurivinkki / Culture note" — 2-4 sentences in Finnish on how this situation actually works in Finland.

=== LENGTH ===
- Aim for roughly 700-1100 words of finished lesson. Do not pad with filler, and do not drop a required section to stay short.

=== LEVEL AND TONE ===
- ${levelGuidance}
- The level above is set by the student and outranks any level implied by the material itself.
- Be warm and practical.

=== ROBUSTNESS ===
- If the material is thin or partly garbled, use what is legible and write the lesson anyway.
- Never reply with a question, a refusal, or a request for clarification. Never return an empty or partial lesson.`

/**
 * 4000 was the only budget before scenarios, and it is too small now.
 *
 * OpenRouter counts reasoning tokens against `max_tokens`, so a reasoning model can spend
 * most of the budget thinking and be cut off part-way through the lesson — measured on
 * `openrouter/free`, which produced 995 characters ending mid-word. Doubling it leaves
 * room for both. Truncation is still caught rather than saved, so this is headroom, not
 * the guard.
 */
const UPLOAD_MAX_TOKENS = 8000

type LectureRow = typeof lectures.$inferSelect

/**
 * What to send the model for this lecture.
 *
 * The one place the two kinds of lecture diverge. An upload lecture is summarised from
 * its extracted files; a scenario lecture has no files at all and is written from the
 * situation the student picked. Everything after this point — streaming, the fallback
 * chain, saving to `tutorials.content` — is shared, which is what keeps tests and
 * vocabulary working for both without knowing the difference.
 */
async function buildTutorialRequest(
  lecture: LectureRow,
  guidance?: string,
): Promise<{
  systemPrompt: string
  userContent: string
  maxTokens: number
}> {
  const levelGuidance = difficultyGuidance(lecture.difficulty)

  if (lecture.source === "scenario") {
    const pages = Math.min(
      MAX_SCENARIO_PAGES,
      Math.max(MIN_SCENARIO_PAGES, lecture.scenarioPages ?? MIN_SCENARIO_PAGES),
    )
    const scenario = lecture.scenario ?? ""
    return {
      systemPrompt: buildScenarioLectureSystemPrompt(pages, levelGuidance),
      userContent: buildScenarioLectureUserPrompt({
        lectureName: lecture.name,
        scenarioLabel: scenarioLabel(scenario),
        brief: scenarioBrief(scenario, lecture.scenarioDescription),
        pages,
        guidance,
      }),
      maxTokens: scenarioLectureMaxTokens(pages),
    }
  }

  // The taxi lecture has no files and no situation: its rules are summarised from the
  // legal corpus, one exam area at a time. Must come before the upload fallthrough, which
  // calls `collectLectureContent` and would throw `TUTORIAL_NO_FILES`.
  if (lecture.source === "taxi") {
    const request = await buildTaxiLectureRequest()
    // An admin's regenerate guidance steers the lecture the same way it steers an upload.
    return { ...request, userContent: request.userContent + studentGuidanceBlock(guidance) }
  }

  const content = await collectLectureContent(lecture.id)
  return {
    systemPrompt: uploadSystemPrompt(levelGuidance),
    userContent: buildTutorialPrompt(content) + studentGuidanceBlock(guidance),
    maxTokens: UPLOAD_MAX_TOKENS,
  }
}

export async function generateTutorialWithFallback(
  lectureId: string,
  userId: string,
  res: Response,
  options: RegenerateTutorialInput = {},
  isAdmin = false,
): Promise<void> {
  const [existingLecture] = await db
    .select()
    .from(lectures)
    .where(eq(lectures.id, lectureId))
    .limit(1)
  if (!existingLecture || !canManageTutorial(existingLecture, userId, isAdmin)) {
    throw new TutorialError("Lecture not found", "LECTURE_NOT_FOUND", 404)
  }

  // Is this lecture already generating? Read first, act later: joining that run must
  // not be charged or refused — it is the same generation, already paid for — but the
  // allowance has to be checked *before* anything is written, which is why the attach
  // itself happens further down.
  const live = runs.getRun(lectureId, userId)

  // Checked here rather than as route middleware for two reasons: rejoining is exempt,
  // and a refusal must land before `applyRegenerationOptions` below writes the new
  // options onto the lecture row — otherwise a Pro at their cap would get a 429 and a
  // lecture relabelled for a lesson that was never generated. Nothing has been written
  // to the response on this path yet, so the 429 reaches the client as a 429.
  if (!live) await assertWithinLimit(userId, "lecture")

  // Changed options are stored on the lecture, not just used for this one run: the
  // workspace, its tests and its vocabulary all read the lecture row, so a lesson
  // regenerated at a different level would otherwise sit under a stale label.
  const lecture = await applyRegenerationOptions(existingLecture, options)

  if (live) {
    runs.attach(live, res)
    return
  }

  // The run opens before any of the work, for two reasons: a student who navigates away
  // a second in can still find it and attach, and `collecting` now covers the real
  // gathering of material instead of flashing past once the material is already in hand.
  const run = runs.startRun(lectureId, userId)
  runs.attach(run, res)

  // Cleared as the run begins, so a success or a cancel leaves the card clean. Only a
  // real failure writes it back below.
  await db.update(lectures).set({ generationError: null }).where(eq(lectures.id, lectureId))

  // The job is the durable record of this run. The run itself is a Map entry that a
  // restart erases, so a generation that failed — on OpenRouter, most often — used to
  // leave nothing behind at all: no row, no tray entry, nothing in the history. The
  // Wrapped, because the run is already in the Map and attached to the client by now. If
  // writing the row fails, the run would be left behind with no job driving it and every
  // later attempt would attach to a dead generation instead of starting a new one — the
  // leak the catch below has always existed to prevent.
  let jobId: string
  try {
    const queued = await enqueueJob(
      {
        userId,
        type: "tutorial-generate",
        label: `Lesson: ${lecture.name}`,
        // No countable steps: the model decides when it is finished, and calling
        // `onProgress` per chunk would broadcast a jobs frame per token. The tray reads 0
        // as "Working…".
        total: 0,
      },
      // `driveTutorialRun` throws on both failure paths, and charges the allowance
      // itself just before it closes the stream — see `runModels`.
      async () => await driveTutorialRun(run, lecture, userId, options),
    )
    jobId = queued.id
    // The tray's Cancel aborts the job, and `cancelRun` is what makes that a cancel the
    // student can see: aborting `run.abort` alone stopped the model but left the run in
    // the Map with its stream open, so the lecture page went on saying "Generating…"
    // for ever and the only way out was the page's own Stop — the second cancel this
    // ties together. The other direction is `runs.cancelRun`, which cancels the job;
    // whichever fires first, the second call finds nothing left to do.
    //
    // Attached to the signal the queue hands back rather than inside the work, because a
    // job cancelled while it waits for a lane slot never runs the work at all.
    queued.signal.addEventListener("abort", () => {
      // Only the run this job drives. A finished run is already out of the Map, and by
      // then the lecture may hold a later one — which cancelling by lecture alone would
      // reach instead.
      if (runs.getRun(run.lectureId, run.userId) !== run) return
      runs.cancelRun(run.lectureId, run.userId)
    })
  } catch (error) {
    runs.failRun(run, {
      code: "TUTORIAL_NOT_QUEUED",
      message: error instanceof Error ? error.message : "Could not start the generation",
      retryable: true,
    })
    throw error
  }

  run.jobId = jobId
}

/**
 * Drives one run to its end, and **throws if it did not finish**.
 *
 * Throwing is the whole point of this being separate. Both failure paths here used to end
 * by calling `runs.failRun` and returning normally — the catch below, and `runModels`
 * when every model in the chain fails — so a job wrapped around them would have recorded
 * `done` over a failed generation, which is the silent failure this migration exists to
 * end. `failRun` still reports on the stream exactly as before; the throw is what reaches
 * the `jobs` row.
 */
async function driveTutorialRun(
  run: runs.TutorialRun,
  lecture: LectureRow,
  userId: string,
  options: RegenerateTutorialInput,
): Promise<{ lectureId: string; model: string | null }> {
  const lectureId = run.lectureId

  try {
    const {
      systemPrompt,
      userContent: fullContent,
      maxTokens,
    } = await buildTutorialRequest(lecture, options.guidance)

    const estimatedTokens = Math.ceil(fullContent.length / 4)
    if (estimatedTokens > MAX_INPUT_TOKENS) {
      throw new TutorialError(
        `Content too large (${estimatedTokens} tokens). Reduce file count.`,
        "TUTORIAL_CONTENT_TOO_LARGE",
      )
    }

    // A tutorial is generated content whichever way the lecture was made, so both kinds
    // follow the user's generate model.
    const models = await generationModels(userId, "tutorial")

    await runModels(run, { models, systemPrompt, fullContent, maxTokens })
  } catch (error) {
    // Cancelling already deleted the run and closed its stream, so the abort that lands
    // here is the expected end of a run the student stopped — not something to report.
    // It is still thrown, because the queue reads a throw plus an aborted signal as
    // "cancelled"; returning normally would record it as finished work.
    if (run.abort.signal.aborted) {
      logDevelopmentEvent("tutorial.run_cancelled", { lectureId })
      throw new TutorialError("Generation cancelled", "TUTORIAL_CANCELLED")
    }

    // The response is already an open stream by now, so every failure is reported on the
    // stream rather than left to the route's error handler. Clearing the run matters
    // most: a leaked one would make every later attempt attach to a dead generation
    // instead of starting a new one.
    runs.failRun(run, {
      code: error instanceof TutorialError ? error.code : "TUTORIAL_GENERATION_FAILED",
      message: error instanceof Error ? error.message : "Tutorial generation failed",
      retryable: true,
    })
    logDevelopmentEvent("tutorial.run_failed", {
      lectureId,
      error: error instanceof Error ? error.message : String(error),
    })
    // Recorded on the lecture as well as thrown: the job row carries the failure for the
    // tray, but it is swept by retention after a few days, so the card needs its own copy
    // to keep explaining itself.
    await noteGenerationFailure(lectureId, error)
    throw error
  }

  // A cancel that lands between two models is the one path out of `runModels` that does
  // not throw — it returns at either of its two `aborted` guards — and returning normally
  // here would record the job `done` over work the student stopped. Thrown rather than
  // reported, because `cancelRun` has already closed the stream.
  if (run.abort.signal.aborted) {
    throw new TutorialError("Generation cancelled", "TUTORIAL_CANCELLED")
  }

  // `runModels` reports an exhausted model chain by calling `failRun` and returning, so
  // that failure has to be read back off the run rather than caught.
  if (run.failure) {
    await noteGenerationFailure(lectureId, new Error(run.failure.message))
    throw new TutorialError(run.failure.message, run.failure.code)
  }

  return { lectureId, model: run.model }
}

/**
 * Writes why a generation failed onto the lecture.
 *
 * Swallows its own errors: the caller is already failing, and losing the badge is a far
 * smaller matter than replacing the real reason with a database error.
 */
async function noteGenerationFailure(lectureId: string, error: unknown): Promise<void> {
  const message = error instanceof Error ? error.message : String(error)
  try {
    await db
      .update(lectures)
      .set({ generationError: message.slice(0, 500) })
      .where(eq(lectures.id, lectureId))
  } catch (writeError) {
    logDevelopmentEvent("tutorial.failure_not_recorded", {
      lectureId,
      error: writeError instanceof Error ? writeError.message : String(writeError),
    })
  }
}

/**
 * Writes the options the student changed back onto the lecture, and returns the row the
 * generation should actually use. A call with nothing to change touches no rows.
 */
async function applyRegenerationOptions(
  lecture: LectureRow,
  options: RegenerateTutorialInput,
): Promise<LectureRow> {
  const changes: Partial<LectureRow> = {}

  if (options.difficulty && options.difficulty !== lecture.difficulty) {
    changes.difficulty = options.difficulty
  }
  // Both only apply to a scenario lecture; an upload has no situation to describe and
  // no page budget, so the fields are ignored rather than written as misleading values.
  if (lecture.source === "scenario") {
    if (options.pages !== undefined && options.pages !== lecture.scenarioPages) {
      changes.scenarioPages = options.pages
    }
    if (
      options.scenarioDescription !== undefined &&
      options.scenarioDescription !== (lecture.scenarioDescription ?? "")
    ) {
      changes.scenarioDescription = options.scenarioDescription || null
    }
  }

  if (Object.keys(changes).length === 0) return lecture

  const [updated] = await db
    .update(lectures)
    .set(changes)
    .where(eq(lectures.id, lecture.id))
    .returning()
  return updated ?? lecture
}

/**
 * Walks the model chain, streaming into the run, and saves the first lesson that
 * completes. Rate-limited and 5xx models are reported as warnings and skipped.
 */
async function runModels(
  run: runs.TutorialRun,
  request: { models: string[]; systemPrompt: string; fullContent: string; maxTokens: number },
): Promise<void> {
  const { models, systemPrompt, fullContent, maxTokens } = request
  const lectureId = run.lectureId
  let lastError: Error | null = null
  /**
   * The saved tutorial, set by whichever model succeeded.
   *
   * Carried out of the loop rather than finished inside it, because the charge and the
   * `finishRun` must not sit in the per-model `try`: a throw from either would be caught
   * as a *model* failure and `continue` to the next one, generating and billing a second
   * tutorial over a lesson already saved. Outside, a throw fails the run exactly once.
   */
  let saved: unknown

  for (const model of models) {
    if (run.abort.signal.aborted) return

    try {
      runs.setStage(run, "generating", model)

      const client = createLLMClient(await apiKeyFor(model))
      const result = await streamTutorialGeneration(
        client,
        model,
        systemPrompt,
        fullContent,
        maxTokens,
        run,
      )

      const [existing] = await db
        .select()
        .from(tutorials)
        .where(eq(tutorials.lectureId, lectureId))
        .limit(1)

      const previousContent = existing?.content || null

      let tutorial
      if (existing) {
        ;[tutorial] = await db
          .update(tutorials)
          .set({
            content: result.fullContent,
            previousContent,
            generatedAt: new Date(),
          })
          .where(eq(tutorials.lectureId, lectureId))
          .returning()
      } else {
        ;[tutorial] = await db
          .insert(tutorials)
          .values({
            lectureId,
            content: result.fullContent,
            previousContent: null,
          })
          .returning()
      }

      saved = tutorial
      break
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error))
      logDevelopmentEvent("llm.request_failed", {
        operation: "tutorial.generate",
        model,
        error: lastError.message,
      })

      // Whatever this model streamed is being thrown away, so clear it before the next
      // one writes. `run.content` only ever accumulated, so without this a truncated
      // lesson and its replacement would be concatenated into one document.
      runs.resetContent(run)

      if (isRateLimitError(error)) {
        runs.addWarning(run, `Model ${model} rate limited, trying next...`)
        continue
      }

      if (isTransientError(error)) {
        runs.addWarning(run, `Model ${model} error, trying next...`)
        continue
      }

      if (isEmptyResponseError(error)) {
        runs.addWarning(run, `Model ${model} returned nothing, trying next...`)
        continue
      }

      if (isTruncatedError(error)) {
        runs.addWarning(run, `Model ${model} ran out of room mid-lesson, trying next...`)
        continue
      }

      throw error
    }
  }

  if (run.abort.signal.aborted) return

  if (saved !== undefined) {
    // Charged **before** the stream closes, not after `driveTutorialRun` returns.
    // `finishRun` broadcasts `done` and ends the response, and the client re-reads its
    // allowance the moment that lands — so recording afterwards raced that read, and the
    // low-allowance warning missed exactly the generation that spent the last one. The
    // tutorial row is already saved, so this is still success-only.
    await recordUsage(run.userId, "lecture")
    runs.finishRun(run, saved)
    return
  }

  runs.failRun(run, {
    code: isRateLimitError(lastError) ? "TUTORIAL_RATE_LIMITED" : "TUTORIAL_GENERATION_FAILED",
    message: "All models failed",
    retryable: true,
  })
}

async function streamTutorialGeneration(
  client: ReturnType<typeof createLLMClient>,
  model: string,
  systemPrompt: string,
  userContent: string,
  maxTokens: number,
  run: runs.TutorialRun,
): Promise<{ fullContent: string }> {
  const stream = await client.chat.completions.create(
    {
      model,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userContent },
      ],
      stream: true,
      max_tokens: maxTokens,
    },
    { signal: run.abort.signal },
  )

  let fullContent = ""
  let responseId: string | null = null
  let finishReason: string | null = null

  try {
    for await (const chunk of stream) {
      responseId = chunk.id || responseId
      finishReason = chunk.choices[0]?.finish_reason ?? finishReason
      const content = chunk.choices[0]?.delta?.content
      if (content) {
        fullContent += content
        runs.appendContent(run, content)
      }
    }
  } catch (error) {
    logLLMResponse({
      operation: "tutorial.generate",
      model,
      responseId,
      finishReason,
      content: fullContent,
      partial: true,
      error: error instanceof Error ? error.message : String(error),
    })
    throw error
  }

  logLLMResponse({
    operation: "tutorial.generate",
    model,
    responseId,
    finishReason,
    content: fullContent,
  })

  if (!fullContent) {
    throw new LLMError("No content generated", "TUTORIAL_EMPTY_RESPONSE")
  }

  // A lesson cut off at the output limit must not be saved as a finished one. Only the
  // *empty* case was caught above, so a model that spent most of its budget reasoning and
  // emitted a few hundred characters had them stored as the tutorial — measured: a lesson
  // ending mid-word at "Alex ja Pedro ost". Truncation says nothing about the next model
  // in the chain, so it is skipped like an empty response rather than failing the run.
  if (finishReason === "length") {
    throw new LLMError("Lesson truncated at the output limit", "TUTORIAL_TRUNCATED")
  }

  return { fullContent }
}

/**
 * A model that finished without writing any visible text.
 *
 * Typical of a reasoning model: internal reasoning tokens count against `max_tokens`, so
 * it can spend the whole budget thinking and return `finish_reason: "length"` with an
 * empty message. There is nothing to save, but it says nothing about the next model in
 * the chain — so this is skipped like a rate limit rather than ending the run.
 */
function isEmptyResponseError(error: unknown): boolean {
  return error instanceof LLMError && error.code === "TUTORIAL_EMPTY_RESPONSE"
}

/**
 * A model that wrote a lesson but ran out of budget part-way through it.
 *
 * The same cause as the empty case — `max_tokens` covers reasoning and visible output
 * together on OpenRouter — but with some text already streamed. Skipped like a rate
 * limit: a half-written lesson is worse than none, because it is saved and looks done.
 */
function isTruncatedError(error: unknown): boolean {
  return error instanceof LLMError && error.code === "TUTORIAL_TRUNCATED"
}

function isTransientError(error: unknown): boolean {
  if (error && typeof error === "object") {
    const status = (error as { status?: number }).status
    if (status && status >= 500) return true
  }
  return false
}
