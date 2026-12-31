import { and, count, desc, eq, isNull, sql } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { ykiTasks } from "../../core/database/schema.js"
import { playbackUrl } from "../../core/tts/cache.js"
import { spokenTexts, tryTaskAudio } from "./audio.service.js"
import {
  BLUEPRINT,
  cefrBelongsToLevel,
  fullExams,
  needsAudio,
  taskTypesFor,
  YKI_PARTS,
  type YkiLevel,
  type YkiPart,
  type YkiTaskType,
} from "./blueprint.js"
import { contentSchemaFor } from "./content.js"
import { YkiError } from "./errors.js"
import { titleKey } from "./generation.service.js"
import type { BankQuery, UpdateTaskInput } from "./validation.js"

export const BANK_PAGE_SIZE = 5

function isDuplicateTitle(error: unknown): boolean {
  for (let current = error; current instanceof Error; current = current.cause) {
    const code = (current as { code?: unknown }).code
    if (code === "23505") return true
    if (current.message.includes("yki_tasks_level_part_title_key_uq")) return true
  }
  return false
}

function notFound(): never {
  throw new YkiError("That task no longer exists.", "YKI_TASK_NOT_FOUND", 404)
}

export async function listBank(query: BankQuery) {
  const filters = [
    query.level ? eq(ykiTasks.level, query.level) : undefined,
    query.part ? eq(ykiTasks.part, query.part) : undefined,
    query.taskType ? eq(ykiTasks.taskType, query.taskType) : undefined,
    query.newOnly ? isNull(ykiTasks.reviewedAt) : undefined,
  ].filter((filter) => filter !== undefined)

  const where = filters.length > 0 ? and(...filters) : undefined

  const [totals] = await db.select({ total: count() }).from(ykiTasks).where(where)

  const rows = await db
    .select()
    .from(ykiTasks)
    .where(where)
    .orderBy(desc(ykiTasks.createdAt))
    .limit(BANK_PAGE_SIZE)
    .offset((query.page - 1) * BANK_PAGE_SIZE)

  const tasks = await Promise.all(
    rows.map(async (row) => ({
      ...row,
      audioUrls: Array.isArray(row.audioKeys)
        ? await Promise.all(row.audioKeys.map((key) => playbackUrl(key)))
        : null,
    })),
  )

  return {
    tasks,
    total: totals?.total ?? 0,
    page: query.page,
    pageSize: BANK_PAGE_SIZE,
  }
}

export async function bankSummary(level: YkiLevel) {
  const rows = await db
    .select({
      part: ykiTasks.part,
      taskType: ykiTasks.taskType,
      total: count(),
      missingAudio: sql<number>`count(*) filter (where ${ykiTasks.audioKeys} is null)`.mapWith(
        Number,
      ),
    })
    .from(ykiTasks)
    .where(eq(ykiTasks.level, level))
    .groupBy(ykiTasks.part, ykiTasks.taskType)

  const byPart = YKI_PARTS.map((part) => BLUEPRINT[part]).map((blueprint) => {
    const entries = blueprint.tasks.map((entry) => {
      const row = rows.find(
        (candidate) => candidate.part === blueprint.part && candidate.taskType === entry.taskType,
      )
      const available = row?.total ?? 0
      return {
        taskType: entry.taskType,
        needed: entry.count,
        available,
        missingAudio: needsAudio(blueprint.part, entry.taskType) ? (row?.missingAudio ?? 0) : 0,
      }
    })

    const exams = fullExams(blueprint.part, (taskType) => {
      const entry = entries.find((candidate) => candidate.taskType === taskType)!
      return entry.available - entry.missingAudio
    })

    return {
      part: blueprint.part,
      minutes: blueprint.minutes,
      tasks: entries,
      exams,
      ready: exams > 0,
    }
  })

  return { level, exams: Math.min(...byPart.map((part) => part.exams)), parts: byPart }
}

export async function getTask(id: string) {
  const [row] = await db.select().from(ykiTasks).where(eq(ykiTasks.id, id)).limit(1)
  return row ?? notFound()
}

export async function updateTask(id: string, userId: string, input: UpdateTaskInput) {
  const task = await getTask(id)
  const part = task.part as YkiPart
  const taskType = task.taskType as YkiTaskType

  const changes: Partial<typeof ykiTasks.$inferInsert> = {}
  if (input.title !== undefined) {
    changes.title = input.title
    changes.titleKey = titleKey(input.title)
  }
  if (input.cefr !== undefined) {
    if (!cefrBelongsToLevel(task.level as YkiLevel, input.cefr)) {
      throw new YkiError(
        `${input.cefr} is not a CEFR tag of the ${task.level} level.`,
        "YKI_CEFR_INVALID",
        400,
      )
    }
    changes.cefr = input.cefr
  }
  if (input.topic !== undefined) changes.topic = input.topic

  let spokenChanged = false
  if (input.content !== undefined) {
    const parsed = contentSchemaFor(task.level as YkiLevel, part, taskType).parse(input.content)
    changes.content = parsed
    spokenChanged =
      needsAudio(part, taskType) &&
      spokenTexts(part, taskType, parsed as Record<string, unknown>).join("\u0000") !==
        spokenTexts(part, taskType, task.content as Record<string, unknown>).join("\u0000")
    if (spokenChanged) changes.audioKeys = null
  }

  const [updated] = await db
    .update(ykiTasks)
    .set(changes)
    .where(eq(ykiTasks.id, id))
    .returning()
    .catch((error: unknown) => {
      if (isDuplicateTitle(error)) {
        throw new YkiError(
          "Another task of that part already has that title.",
          "YKI_TITLE_TAKEN",
          409,
        )
      }
      throw error
    })

  if (!updated) notFound()
  if (!spokenChanged) return updated

  await tryTaskAudio(id, userId)
  return getTask(id)
}

export async function markReviewed(id: string) {
  const [updated] = await db
    .update(ykiTasks)
    .set({ reviewedAt: new Date() })
    .where(eq(ykiTasks.id, id))
    .returning()
  return updated ?? notFound()
}

export async function deleteTask(id: string) {
  const [deleted] = await db
    .delete(ykiTasks)
    .where(eq(ykiTasks.id, id))
    .returning({ id: ykiTasks.id })
  if (!deleted) notFound()
}

export function blueprintForOptions() {
  return YKI_PARTS.map((part) => BLUEPRINT[part]).map((blueprint) => ({
    part: blueprint.part,
    minutes: blueprint.minutes,
    taskTypes: taskTypesFor(blueprint.part),
    tasks: blueprint.tasks,
  }))
}
