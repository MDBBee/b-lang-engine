import { eq } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { lectures, tutorials } from "../../core/database/schema.js"
import { createLLMClient, LLMError } from "../../core/llm/client.js"
import { logDevelopmentEvent, logLLMResponse } from "../../core/logging.js"
import { describeModelFailure, publicReason } from "../../core/llm/failure.js"
import { isRateLimitError } from "../../core/llm/models.js"
import { apiKeyFor } from "../../core/llm/catalogue.js"
import { generationModels, thinkingFor } from "../settings/service.js"
import type { ThinkingEffort } from "../settings/service.js"
import { enqueueJob } from "../../core/jobs/queue.js"
import { assertWithinLimit, recordUsage } from "../limits/service.js"
import type { Response } from "express"
import * as runs from "./runs.js"
import type { RegenerateTutorialInput } from "./validation.js"
import { canManageTutorial } from "./permissions.js"
import { TutorialError } from "./service.js"
import type { LectureRow } from "./service.js"
import { buildTutorialRequest } from "./prompt.js"

export function liveRun(lectureId: string, userId: string) {
  return runs.getRun(lectureId, userId)
}

export const attachToRun = runs.attach

export const cancelRun = runs.cancelRun

const MAX_INPUT_TOKENS = 100000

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
      message: publicReason(error),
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
      message: publicReason(error),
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
  const message = publicReason(error)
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
    message: lastError
      ? describeModelFailure(run.model ?? "The selected AI model", lastError).message
      : "No model is available to write this lesson.",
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
