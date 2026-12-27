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
import { generationModels, thinkingFor } from "../settings/service.js"
import type { ThinkingEffort } from "../settings/service.js"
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

export function liveRun(lectureId: string, userId: string) {
  return runs.getRun(lectureId, userId)
}

export const attachToRun = runs.attach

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

const UPLOAD_MAX_TOKENS = 8000

type LectureRow = typeof lectures.$inferSelect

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

  if (lecture.source === "taxi") {
    const request = await buildTaxiLectureRequest()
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

  const live = runs.getRun(lectureId, userId)

  if (!live) await assertWithinLimit(userId, "lecture")

  const lecture = await applyRegenerationOptions(existingLecture, options)

  if (live) {
    runs.attach(live, res)
    return
  }

  const run = runs.startRun(lectureId, userId)
  runs.attach(run, res)

  await db.update(lectures).set({ generationError: null }).where(eq(lectures.id, lectureId))

  let jobId: string
  try {
    const queued = await enqueueJob(
      {
        userId,
        type: "tutorial-generate",
        label: `Lesson: ${lecture.name}`,
        total: 0,
      },
      async () => await driveTutorialRun(run, lecture, userId, options),
    )
    jobId = queued.id
    queued.signal.addEventListener("abort", () => {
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

    const models = await generationModels(userId, "tutorial")

    await runModels(run, { models, systemPrompt, fullContent, maxTokens })
  } catch (error) {
    if (run.abort.signal.aborted) {
      logDevelopmentEvent("tutorial.run_cancelled", { lectureId })
      throw new TutorialError("Generation cancelled", "TUTORIAL_CANCELLED")
    }

    runs.failRun(run, {
      code: error instanceof TutorialError ? error.code : "TUTORIAL_GENERATION_FAILED",
      message: error instanceof Error ? error.message : "Tutorial generation failed",
      retryable: true,
    })
    logDevelopmentEvent("tutorial.run_failed", {
      lectureId,
      error: error instanceof Error ? error.message : String(error),
    })
    await noteGenerationFailure(lectureId, error)
    throw error
  }

  if (run.abort.signal.aborted) {
    throw new TutorialError("Generation cancelled", "TUTORIAL_CANCELLED")
  }

  if (run.failure) {
    await noteGenerationFailure(lectureId, new Error(run.failure.message))
    throw new TutorialError(run.failure.message, run.failure.code)
  }

  return { lectureId, model: run.model }
}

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

async function applyRegenerationOptions(
  lecture: LectureRow,
  options: RegenerateTutorialInput,
): Promise<LectureRow> {
  const changes: Partial<LectureRow> = {}

  if (options.difficulty && options.difficulty !== lecture.difficulty) {
    changes.difficulty = options.difficulty
  }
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

async function runModels(
  run: runs.TutorialRun,
  request: { models: string[]; systemPrompt: string; fullContent: string; maxTokens: number },
): Promise<void> {
  const { models, systemPrompt, fullContent, maxTokens } = request
  const lectureId = run.lectureId
  const effort = await thinkingFor(run.userId, "generate")
  let lastError: Error | null = null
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
        effort,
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
  effort: ThinkingEffort,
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
      reasoning_effort: effort,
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

  if (finishReason === "length") {
    throw new LLMError("Lesson truncated at the output limit", "TUTORIAL_TRUNCATED")
  }

  return { fullContent }
}

function isEmptyResponseError(error: unknown): boolean {
  return error instanceof LLMError && error.code === "TUTORIAL_EMPTY_RESPONSE"
}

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
