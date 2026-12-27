import { and, desc, eq, inArray, isNotNull, or, sql } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { ykiAttempts, ykiTasks } from "../../core/database/schema.js"
import { playbackUrl } from "../../core/tts/cache.js"
import { appMaxRecordingSeconds, assertWithinLimit, recordUsage } from "../limits/service.js"
import {
  assertLevelEnabled,
  BLUEPRINT,
  ENABLED_LEVELS,
  LEVEL_LABELS,
  needsAudio,
  tasksPerAttempt,
  YKI_LEVELS,
  type YkiLevel,
  type YkiPart,
  type YkiTaskType,
} from "./blueprint.js"
import { drawTasks } from "./draw.js"
import { YkiError } from "./errors.js"
import { publicTask, type TaskSnapshot } from "./public-task.js"
import { scoreClosedItems } from "./scoring.js"

const GRACE_MS = 30 * 1000

const RECENT_ATTEMPTS = 10

export type AttemptRow = typeof ykiAttempts.$inferSelect

function notFound(): never {
  throw new YkiError("That attempt no longer exists.", "YKI_ATTEMPT_NOT_FOUND", 404)
}

function snapshotOf(attempt: AttemptRow): TaskSnapshot[] {
  return attempt.tasks as TaskSnapshot[]
}

function expired(attempt: AttemptRow): boolean {
  if (!attempt.deadlineAt) return false
  return Date.now() > attempt.deadlineAt.getTime() + GRACE_MS
}

export async function attemptFor(id: string, userId: string): Promise<AttemptRow> {
  const [row] = await db
    .select()
    .from(ykiAttempts)
    .where(and(eq(ykiAttempts.id, id), eq(ykiAttempts.userId, userId)))
    .limit(1)
  return row ?? notFound()
}

export async function serializeAttempt(attempt: AttemptRow) {
  const open = attempt.status === "in_progress"
  const tasks = snapshotOf(attempt)

  return {
    id: attempt.id,
    level: attempt.level,
    part: attempt.part,
    status: attempt.status,
    minutes: BLUEPRINT[attempt.part as YkiPart].minutes,
    startedAt: attempt.startedAt,
    deadlineAt: attempt.deadlineAt,
    submittedAt: attempt.submittedAt,
    maxRecordingSeconds: await appMaxRecordingSeconds(),
    tasks: open ? tasks.map(publicTask) : tasks,
    answers: attempt.answers,
    result: attempt.result,
  }
}

async function availablePool(level: YkiLevel, part: YkiPart) {
  const rows = await db
    .select({
      id: ykiTasks.id,
      level: ykiTasks.level,
      part: ykiTasks.part,
      taskType: ykiTasks.taskType,
      cefr: ykiTasks.cefr,
      topic: ykiTasks.topic,
      title: ykiTasks.title,
      content: ykiTasks.content,
      audioKeys: ykiTasks.audioKeys,
    })
    .from(ykiTasks)
    .where(and(eq(ykiTasks.level, level), eq(ykiTasks.part, part)))

  return rows
    .map((row) => ({ ...row, part: row.part as YkiPart, taskType: row.taskType as YkiTaskType }))
    .filter((row) => {
      if (!needsAudio(row.part, row.taskType)) return true
      return Array.isArray(row.audioKeys) && row.audioKeys.length > 0
    })
}

async function seenTaskIds(userId: string, level: YkiLevel, part: YkiPart): Promise<Set<string>> {
  const rows = await db
    .select({ tasks: ykiAttempts.tasks })
    .from(ykiAttempts)
    .where(
      and(eq(ykiAttempts.userId, userId), eq(ykiAttempts.level, level), eq(ykiAttempts.part, part)),
    )

  const ids = new Set<string>()
  for (const row of rows) {
    for (const task of row.tasks as TaskSnapshot[]) ids.add(task.id)
  }
  return ids
}

async function readinessFor(level: YkiLevel) {
  const rows = await db
    .select({
      part: ykiTasks.part,
      taskType: ykiTasks.taskType,
      usable: sql<number>`count(*) filter (where ${ykiTasks.audioKeys} is not null)`.mapWith(
        Number,
      ),
      total: sql<number>`count(*)`.mapWith(Number),
    })
    .from(ykiTasks)
    .where(eq(ykiTasks.level, level))
    .groupBy(ykiTasks.part, ykiTasks.taskType)

  return Object.values(BLUEPRINT).map((blueprint) => {
    const ready = blueprint.tasks.every((entry) => {
      const row = rows.find(
        (candidate) => candidate.part === blueprint.part && candidate.taskType === entry.taskType,
      )
      if (!row) return false
      const usable = needsAudio(blueprint.part, entry.taskType) ? row.usable : row.total
      return usable >= entry.count
    })

    return {
      part: blueprint.part,
      minutes: blueprint.minutes,
      taskCount: tasksPerAttempt(blueprint.part),
      ready,
    }
  })
}

export async function overview(userId: string, level: YkiLevel) {
  assertLevelEnabled(level)

  const attempts = await db
    .select({
      id: ykiAttempts.id,
      level: ykiAttempts.level,
      part: ykiAttempts.part,
      status: ykiAttempts.status,
      startedAt: ykiAttempts.startedAt,
      submittedAt: ykiAttempts.submittedAt,
      result: ykiAttempts.result,
    })
    .from(ykiAttempts)
    .where(eq(ykiAttempts.userId, userId))
    .orderBy(desc(ykiAttempts.startedAt))
    .limit(RECENT_ATTEMPTS)

  return {
    levels: YKI_LEVELS.map((value) => ({
      value,
      label: LEVEL_LABELS[value],
      enabled: ENABLED_LEVELS.includes(value),
    })),
    level,
    parts: await readinessFor(level),
    attempts,
    maxRecordingSeconds: await appMaxRecordingSeconds(),
  }
}

export async function startAttempt(userId: string, level: YkiLevel, part: YkiPart) {
  assertLevelEnabled(level)

  const [open] = await db
    .select()
    .from(ykiAttempts)
    .where(
      and(
        eq(ykiAttempts.userId, userId),
        eq(ykiAttempts.level, level),
        eq(ykiAttempts.part, part),
        eq(ykiAttempts.status, "in_progress"),
      ),
    )
    .orderBy(desc(ykiAttempts.startedAt))
    .limit(1)

  if (open && !expired(open)) return open

  await assertWithinLimit(userId, "yki-exam")

  const pool = await availablePool(level, part)
  const seen = await seenTaskIds(userId, level, part)
  const { drawn, short } = drawTasks(part, pool, seen)

  if (short.length > 0) {
    throw new YkiError(
      "There are not enough tasks in the bank for this part yet.",
      "YKI_BANK_INSUFFICIENT",
      409,
    )
  }

  const minutes = BLUEPRINT[part].minutes
  const [created] = await db
    .insert(ykiAttempts)
    .values({
      userId,
      level,
      part,
      tasks: drawn,
      answers: {},
      deadlineAt: minutes === null ? null : new Date(Date.now() + minutes * 60 * 1000),
    })
    .returning()

  if (!created) notFound()

  await recordUsage(userId, "yki-exam")
  return created
}

function answerKeysOf(tasks: TaskSnapshot[]): Set<string> {
  const keys = new Set<string>()

  for (const task of tasks) {
    if (task.part === "reading" || task.part === "listening") {
      const items =
        task.part === "listening"
          ? (task.content.segments as Record<string, unknown>[]).flatMap(
              (segment) => segment.items as Record<string, unknown>[],
            )
          : ((task.content.items as Record<string, unknown>[]) ?? [])
      for (const item of items) keys.add(item.id as string)
      continue
    }

    keys.add(task.id)
    if (task.taskType === "dialogue") {
      const turns = (task.content.turns as unknown[]) ?? []
      for (let index = 0; index < turns.length; index += 1) keys.add(`${task.id}:${index}`)
    }
  }

  return keys
}

export async function saveAnswers(id: string, userId: string, patch: Record<string, unknown>) {
  const attempt = await attemptFor(id, userId)

  if (attempt.status !== "in_progress") {
    throw new YkiError("That attempt has already been handed in.", "YKI_ATTEMPT_CLOSED", 409)
  }

  if (expired(attempt)) {
    throw new YkiError("Your time for this part is up.", "YKI_TIME_UP", 409)
  }

  const allowed = answerKeysOf(snapshotOf(attempt))
  const unknown = Object.keys(patch).filter((key) => !allowed.has(key))
  if (unknown.length > 0) {
    throw new YkiError("That answer does not belong to this attempt.", "YKI_ANSWER_UNKNOWN", 400)
  }

  const [updated] = await db
    .update(ykiAttempts)
    .set({
      answers: sql`${ykiAttempts.answers} || ${JSON.stringify(patch)}::jsonb`,
      updatedAt: new Date(),
    })
    .where(and(eq(ykiAttempts.id, id), eq(ykiAttempts.status, "in_progress")))
    .returning()

  if (!updated) {
    throw new YkiError("That attempt has already been handed in.", "YKI_ATTEMPT_CLOSED", 409)
  }

  return updated
}

export async function submitAttempt(id: string, userId: string) {
  const attempt = await attemptFor(id, userId)
  if (attempt.status !== "in_progress") return attempt

  const tasks = snapshotOf(attempt)
  const answers = (attempt.answers ?? {}) as Record<string, unknown>
  const closed = scoreClosedItems(tasks, answers)

  const [updated] = await db
    .update(ykiAttempts)
    .set({
      status: "submitted",
      submittedAt: new Date(),
      updatedAt: new Date(),
      result: { closed },
    })
    .where(and(eq(ykiAttempts.id, id), eq(ykiAttempts.status, "in_progress")))
    .returning()

  return updated ?? attemptFor(id, userId)
}

export async function attemptAudioUrl(id: string, userId: string, taskId: string, index: number) {
  const attempt = await attemptFor(id, userId)
  const task = snapshotOf(attempt).find((candidate) => candidate.id === taskId)
  const key = task?.audioKeys?.[index]

  if (!key) {
    throw new YkiError("That recording is not part of this attempt.", "YKI_AUDIO_NOT_FOUND", 404)
  }

  return { url: await playbackUrl(key) }
}
