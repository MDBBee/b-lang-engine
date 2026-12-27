import { randomInt } from "node:crypto"
import { and, desc, eq } from "drizzle-orm"
import { z } from "zod"
import { zodResponseFormat } from "openai/helpers/zod"
import { db } from "../../core/database/index.js"
import { ykiTasks } from "../../core/database/schema.js"
import { LLMClientFactory } from "../../core/llm/factory.js"
import { apiKeyFor } from "../../core/llm/catalogue.js"
import { logDevelopmentEvent } from "../../core/logging.js"
import { thinkingFor } from "../settings/service.js"
import { tryTaskAudio } from "./audio.service.js"
import {
  BLUEPRINT,
  needsAudio,
  type YkiLevel,
  type YkiPart,
  type YkiTaskType,
} from "./blueprint.js"
import { contentSchemaFor, finishContent, modelSchemaFor } from "./content.js"
import { YkiError } from "./errors.js"
import { buildYkiPrompt, YKI_TOPICS } from "./prompts.js"

const MAX_TASK_TOKENS = 6000

const AVOID_TITLE_COUNT = 40

export type GenerateTasksInput = {
  level: YkiLevel
  part: YkiPart
  taskType: YkiTaskType | "all"
  cefr: string
  count: number
  model: string
}

export type PlannedTask = { part: YkiPart; taskType: YkiTaskType }

export function titleKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .replace(/\s+/g, " ")
    .trim()
}

export function plannedTasks(input: GenerateTasksInput): PlannedTask[] {
  if (input.taskType !== "all") {
    return Array.from({ length: input.count }, () => ({
      part: input.part,
      taskType: input.taskType as YkiTaskType,
    }))
  }

  const planned: PlannedTask[] = []
  for (let set = 0; set < input.count; set += 1) {
    for (const entry of BLUEPRINT[input.part].tasks) {
      for (let i = 0; i < entry.count; i += 1) {
        planned.push({ part: input.part, taskType: entry.taskType })
      }
    }
  }
  return planned
}

export function plannedTaskTotal(input: GenerateTasksInput): number {
  return plannedTasks(input).length
}

export type GenerationSummary = {
  level: YkiLevel
  part: YkiPart
  total: number
  saved: number
  skipped: number
  failed: number
  audioFailed: number
  cancelled: boolean
  lastFailure: string | null
}

async function recentTitles(level: YkiLevel, part: YkiPart): Promise<string[]> {
  const rows = await db
    .select({ title: ykiTasks.title })
    .from(ykiTasks)
    .where(and(eq(ykiTasks.level, level), eq(ykiTasks.part, part)))
    .orderBy(desc(ykiTasks.createdAt))
    .limit(AVOID_TITLE_COUNT)
  return rows.map((row) => row.title)
}

export async function generateTasks(
  userId: string,
  input: GenerateTasksInput,
  options: {
    onProgress?: (done: number) => void
    signal?: AbortSignal
  } = {},
): Promise<GenerationSummary> {
  const planned = plannedTasks(input)
  const factory = LLMClientFactory.getInstance()
  const client = factory.getClient(await apiKeyFor(input.model))
  const effort = await thinkingFor(userId, "generate")
  const avoidTitles = await recentTitles(input.level, input.part)

  const summary: GenerationSummary = {
    level: input.level,
    part: input.part,
    total: planned.length,
    saved: 0,
    skipped: 0,
    failed: 0,
    audioFailed: 0,
    cancelled: false,
    lastFailure: null,
  }

  for (const [index, task] of planned.entries()) {
    if (options.signal?.aborted) {
      summary.cancelled = true
      break
    }

    const topic = YKI_TOPICS[randomInt(YKI_TOPICS.length)]!
    const prompt = buildYkiPrompt({
      level: input.level,
      cefr: input.cefr,
      part: task.part,
      taskType: task.taskType,
      topic,
      avoidTitles,
    })

    const outputSchema = z.object({
      title: z.string().min(1),
      content: modelSchemaFor(task.part, task.taskType),
    })

    const operation = "yki.generate_task"
    const completion = await factory
      .executeWithRetry(
        () =>
          client.chat.completions.parse({
            model: input.model,
            response_format: zodResponseFormat(outputSchema, "yki_task"),
            max_tokens: MAX_TASK_TOKENS,
            reasoning_effort: effort,
            messages: [
              { role: "system", content: prompt.system },
              { role: "user", content: prompt.user },
            ],
          }),
        { model: input.model, operation },
      )
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error)
        logDevelopmentEvent("llm.request_failed", { operation, taskType: task.taskType, message })
        summary.lastFailure = message
        return null
      })

    const output = completion?.choices[0]?.message.parsed
    if (!output || output.title.trim().length === 0) {
      summary.failed += 1
      summary.lastFailure ??= `The model returned nothing usable for a ${task.taskType} task.`
      options.onProgress?.(index + 1)
      continue
    }

    const finished = finishContent(task.part, task.taskType, output.content)
    const content = contentSchemaFor(task.part, task.taskType).safeParse(finished)
    if (!content.success) {
      const message = `${task.taskType}: ${content.error.issues[0]?.message ?? "invalid content"}`
      logDevelopmentEvent("yki.task_invalid", { taskType: task.taskType, message })
      summary.lastFailure = message
      summary.failed += 1
      options.onProgress?.(index + 1)
      continue
    }

    const [inserted] = await db
      .insert(ykiTasks)
      .values({
        level: input.level,
        part: task.part,
        taskType: task.taskType,
        cefr: input.cefr,
        topic,
        title: output.title.trim(),
        content: content.data,
        titleKey: titleKey(output.title),
        createdBy: userId,
      })
      .onConflictDoNothing()
      .returning({ id: ykiTasks.id })

    if (!inserted) {
      summary.skipped += 1
      options.onProgress?.(index + 1)
      continue
    }

    summary.saved += 1
    avoidTitles.unshift(output.title)

    if (needsAudio(task.part, task.taskType)) {
      const spoken = await tryTaskAudio(inserted.id, userId)
      if (!spoken) summary.audioFailed += 1
    }

    options.onProgress?.(index + 1)
  }

  if (summary.saved === 0 && !summary.cancelled) {
    throw new YkiError(
      summary.lastFailure ?? "No YKI tasks could be generated.",
      "GENERATION_PRODUCED_NOTHING",
      502,
    )
  }

  return summary
}
