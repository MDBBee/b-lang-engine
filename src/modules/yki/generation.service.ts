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
  LEVEL_CEFR,
  needsAudio,
  PART_LABELS,
  TASK_TYPE_LABELS,
  YKI_PARTS,
  type YkiLevel,
  type YkiPart,
  type YkiTaskType,
} from "./blueprint.js"
import { contentSchemaFor, finishContent, modelSchemaFor } from "./content.js"
import { YkiError } from "./errors.js"
import { buildYkiPrompt, YKI_TOPICS } from "./prompts.js"

const MAX_TASK_TOKENS = 6000

const AVOID_TITLE_COUNT = 40

const MAX_TRIES = 3

export type PlannedTask = { part: YkiPart; taskType: YkiTaskType; cefr: string }

export function titleKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .replace(/\s+/g, " ")
    .trim()
}

export function plannedTasks(level: YkiLevel): PlannedTask[] {
  const tags = LEVEL_CEFR[level]
  return YKI_PARTS.flatMap((part) =>
    BLUEPRINT[part].tasks.flatMap((entry) =>
      Array.from({ length: entry.count }, () => ({ part, taskType: entry.taskType })),
    ),
  ).map((task, index) => ({ ...task, cefr: tags[index % tags.length]! }))
}

export function missingTasks(
  level: YkiLevel,
  parts: {
    part: YkiPart
    tasks: { taskType: YkiTaskType; needed: number; available: number }[]
  }[],
): PlannedTask[] {
  const entries = parts.flatMap(({ part, tasks }) => tasks.map((task) => ({ part, ...task })))
  const sets = Math.max(1, ...entries.map((entry) => Math.ceil(entry.available / entry.needed)))
  const planned = plannedTasks(level)

  return entries.flatMap((entry) => {
    const matching = planned.filter(
      (task) => task.part === entry.part && task.taskType === entry.taskType,
    )
    return Array.from(
      { length: entry.needed * sets - entry.available },
      (_, index) => matching[index % matching.length]!,
    )
  })
}

export type GenerationSummary = {
  level: YkiLevel
  model: string
  total: number
  saved: number
  failed: number
  audioFailed: number
  cancelled: boolean
  failures: { item: string; reason: string }[]
}

type TaskOutcome =
  | { status: "saved"; id: string; title: string }
  | { status: "duplicate"; reason: string; title: string }
  | { status: "unusable" | "provider_failed"; reason: string }

async function recentTitles(level: YkiLevel, part: YkiPart): Promise<string[]> {
  const rows = await db
    .select({ title: ykiTasks.title })
    .from(ykiTasks)
    .where(and(eq(ykiTasks.level, level), eq(ykiTasks.part, part)))
    .orderBy(desc(ykiTasks.createdAt))
    .limit(AVOID_TITLE_COUNT)
  return rows.map((row) => row.title)
}

async function generateTask(
  userId: string,
  level: YkiLevel,
  model: string,
  task: PlannedTask,
  avoidTitles: string[],
): Promise<TaskOutcome> {
  const factory = LLMClientFactory.getInstance()
  const client = factory.getClient(await apiKeyFor(model))
  const effort = await thinkingFor(userId, "generate")
  const topic = YKI_TOPICS[randomInt(YKI_TOPICS.length)]!
  const prompt = buildYkiPrompt({ level, ...task, topic, avoidTitles })
  const operation = "yki.generate_task"

  const outputSchema = z.object({
    title: z.string().min(1),
    content: modelSchemaFor(task.part, task.taskType),
  })

  let completion
  try {
    completion = await factory.executeWithRetry(
      () =>
        client.chat.completions.parse({
          model,
          response_format: zodResponseFormat(outputSchema, "yki_task"),
          max_tokens: MAX_TASK_TOKENS,
          reasoning_effort: effort,
          messages: [
            { role: "system", content: prompt.system },
            { role: "user", content: prompt.user },
          ],
        }),
      { model, operation },
    )
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    logDevelopmentEvent("llm.request_failed", { operation, taskType: task.taskType, reason })
    return { status: "provider_failed", reason }
  }

  const output = completion.choices[0]?.message.parsed
  const title = output?.title.trim()
  if (!output || !title) {
    return {
      status: "unusable",
      reason: `The model returned nothing usable for a ${task.taskType} task.`,
    }
  }

  const finished = finishContent(level, task.part, task.taskType, output.content)
  const content = contentSchemaFor(level, task.part, task.taskType).safeParse(finished)
  if (!content.success) {
    const reason = `Invalid content for ${task.taskType}: ${content.error.issues[0]?.message ?? "invalid content"}`
    logDevelopmentEvent("yki.task_invalid", { taskType: task.taskType, reason })
    return { status: "unusable", reason }
  }

  const [inserted] = await db
    .insert(ykiTasks)
    .values({
      level,
      part: task.part,
      taskType: task.taskType,
      cefr: task.cefr,
      topic,
      title,
      content: content.data,
      titleKey: titleKey(title),
      createdBy: userId,
    })
    .onConflictDoNothing()
    .returning({ id: ykiTasks.id })

  return inserted
    ? { status: "saved", id: inserted.id, title }
    : { status: "duplicate", title, reason: `A task called "${title}" already exists.` }
}

export async function generateExam(
  userId: string,
  input: { level: YkiLevel; model: string; exams: number; planned: PlannedTask[] },
  options: {
    onProgress?: (done: number) => void
    signal?: AbortSignal
  } = {},
): Promise<GenerationSummary> {
  const { level, model, exams, planned } = input
  const total = planned.length * exams
  const titles = new Map<YkiPart, string[]>()
  for (const part of YKI_PARTS) titles.set(part, await recentTitles(level, part))

  const summary: GenerationSummary = {
    level,
    model,
    total,
    saved: 0,
    failed: 0,
    audioFailed: 0,
    cancelled: false,
    failures: [],
  }

  for (let index = 0; index < total; index += 1) {
    const task = planned[index % planned.length]!
    const avoidTitles = titles.get(task.part)!
    const item = `${PART_LABELS[task.part]}, ${TASK_TYPE_LABELS[task.taskType]}`
    let outcome: TaskOutcome | null = null

    for (let tries = 0; tries < MAX_TRIES && !options.signal?.aborted; tries += 1) {
      outcome = await generateTask(userId, level, model, task, avoidTitles)
      if ("title" in outcome) {
        avoidTitles.unshift(outcome.title)
        avoidTitles.splice(AVOID_TITLE_COUNT)
      }
      if (outcome.status === "saved" || outcome.status === "provider_failed") break
    }

    if (outcome?.status === "saved") {
      summary.saved += 1
      if (needsAudio(task.part, task.taskType)) {
        const reason = await tryTaskAudio(outcome.id, userId)
        if (reason) {
          summary.audioFailed += 1
          summary.failures.push({ item: `${item} recording: ${outcome.title}`, reason })
        }
      }
    } else if (outcome) {
      summary.failed += 1
      summary.failures.push({ item, reason: outcome.reason })
    }

    if (options.signal?.aborted) {
      summary.cancelled = true
      break
    }
    options.onProgress?.(index + 1)
  }

  if (summary.saved === 0 && !summary.cancelled) {
    throw new YkiError(
      summary.failures.at(-1)?.reason ?? "No YKI tasks could be generated.",
      "GENERATION_PRODUCED_NOTHING",
      502,
    )
  }

  return summary
}
