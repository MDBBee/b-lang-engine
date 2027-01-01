import { randomUUID } from "node:crypto"
import { and, desc, eq, isNotNull, sql } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { ykiAttempts, ykiTasks } from "../../core/database/schema.js"
import { repeatMessage, splitByHistory, type QuestionHistory } from "../../core/exam-repeats.js"
import { playbackUrl } from "../../core/tts/cache.js"
import { appMaxRecordingSeconds, assertWithinLimit, recordUsage } from "../limits/service.js"
import {
  BLUEPRINT,
  LEVEL_CEFR,
  LEVEL_LABELS,
  fullExams,
  needsAudio,
  nextPart,
  tasksPerAttempt,
  YKI_LEVELS,
  YKI_PARTS,
  type YkiLevel,
  type YkiPart,
  type YkiTaskType,
  drawTasks,
} from "./blueprint.js"
import { YkiError } from "./errors.js"
import { publicTask, type TaskSnapshot } from "./public-task.js"
import { scoreClosedItems } from "./grading.js"

const GRACE_MS = 30 * 1000

const RECENT_EXAMS = 10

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

export function partScore(result: unknown) {
  const scored = (result ?? {}) as {
    percentage?: number
    closed?: { total: number; percentage: number }
    overall?: { estimatedLevel: string }
  }
  const closed = scored.closed?.total ? scored.closed.percentage : null
  return {
    percentage: scored.percentage ?? closed,
    estimatedLevel: scored.overall?.estimatedLevel ?? null,
  }
}

async function examParts(examId: string, userId: string) {
  const rows = await db
    .select({
      id: ykiAttempts.id,
      part: ykiAttempts.part,
      status: ykiAttempts.status,
      result: ykiAttempts.result,
    })
    .from(ykiAttempts)
    .where(and(eq(ykiAttempts.examId, examId), eq(ykiAttempts.userId, userId)))

  return YKI_PARTS.map((part) => {
    const row = rows.find((candidate) => candidate.part === part)
    return {
      part,
      attemptId: row?.id ?? null,
      status: row?.status ?? null,
      ...partScore(row?.result),
    }
  })
}

export async function serializeAttempt(attempt: AttemptRow) {
  const open = attempt.status === "in_progress"
  const tasks = snapshotOf(attempt)

  return {
    id: attempt.id,
    level: attempt.level,
    levelLabel: LEVEL_LABELS[attempt.level as YkiLevel],
    part: attempt.part,
    status: attempt.status,
    minutes: BLUEPRINT[attempt.part as YkiPart].minutes,
    startedAt: attempt.startedAt,
    deadlineAt: attempt.deadlineAt,
    submittedAt: attempt.submittedAt,
    maxRecordingSeconds: await appMaxRecordingSeconds(),
    examParts: attempt.examId ? await examParts(attempt.examId, attempt.userId) : null,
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

export function hasAnswer(value: unknown): boolean {
  if (value === undefined || value === null) return false
  if (typeof value === "string") return value.trim().length > 0
  if (typeof value !== "object") return true
  const { text, transcript } = value as { text?: string; transcript?: string }
  return Boolean((text ?? transcript)?.trim())
}

function fullyAnswered(task: TaskSnapshot, answers: Record<string, unknown>): boolean {
  const keys = [...answerKeysOf([task])]
  const wanted = task.taskType === "dialogue" ? keys.filter((key) => key !== task.id) : keys
  return wanted.every((key) => hasAnswer(answers[key]))
}

async function taskHistory(
  userId: string,
  level: YkiLevel,
  part: YkiPart,
): Promise<QuestionHistory> {
  const rows = await db
    .select({ tasks: ykiAttempts.tasks, answers: ykiAttempts.answers })
    .from(ykiAttempts)
    .where(
      and(eq(ykiAttempts.userId, userId), eq(ykiAttempts.level, level), eq(ykiAttempts.part, part)),
    )

  const history: QuestionHistory = new Map()
  for (const row of rows) {
    const answers = row.answers as Record<string, unknown>
    for (const task of row.tasks as TaskSnapshot[]) {
      history.set(task.id, fullyAnswered(task, answers) || history.get(task.id) === true)
    }
  }
  return history
}

async function assertEnoughNewTasks(userId: string, level: YkiLevel): Promise<void> {
  const tally = { requested: 0, fresh: 0, unfinished: 0 }
  await Promise.all(
    YKI_PARTS.map(async (part) => {
      const [pool, history] = await Promise.all([
        availablePool(level, part),
        taskHistory(userId, level, part),
      ])
      for (const entry of BLUEPRINT[part].tasks) {
        const matching = pool.filter((task) => task.taskType === entry.taskType)
        const { fresh, unfinished } = splitByHistory(matching, (task) => task.id, history)
        tally.requested += entry.count
        tally.fresh += Math.min(entry.count, fresh.length)
        tally.unfinished += unfinished.length
      }
    }),
  )
  if (tally.fresh < tally.requested) {
    throw new YkiError(repeatMessage(tally, "task"), "YKI_REPEATS", 409)
  }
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

  return YKI_PARTS.map((part) => BLUEPRINT[part]).map((blueprint) => {
    const exams = fullExams(blueprint.part, (taskType) => {
      const row = rows.find(
        (candidate) => candidate.part === blueprint.part && candidate.taskType === taskType,
      )
      if (!row) return 0
      return needsAudio(blueprint.part, taskType) ? row.usable : row.total
    })

    return {
      part: blueprint.part,
      minutes: blueprint.minutes,
      taskCount: tasksPerAttempt(blueprint.part),
      exams,
      ready: exams > 0,
    }
  })
}

export async function overview(userId: string) {
  const rows = await db
    .select({
      id: ykiAttempts.id,
      examId: ykiAttempts.examId,
      level: ykiAttempts.level,
      part: ykiAttempts.part,
      status: ykiAttempts.status,
      startedAt: ykiAttempts.startedAt,
    })
    .from(ykiAttempts)
    .where(eq(ykiAttempts.userId, userId))
    .orderBy(desc(ykiAttempts.startedAt))

  const exams = new Map<string, typeof rows>()
  for (const row of rows) {
    const key = row.examId ?? row.id
    exams.set(key, [...(exams.get(key) ?? []), row])
  }

  const levels = await Promise.all(
    YKI_LEVELS.map(async (level) => {
      const parts = await readinessFor(level)
      const latest = rows.find((row) => row.examId !== null && row.level === level)
      const taken = latest ? exams.get(latest.examId!)! : []
      const handedIn = taken.filter((row) => row.status !== "in_progress").length

      return {
        value: level,
        label: LEVEL_LABELS[level],
        cefr: LEVEL_CEFR[level],
        parts,
        exams: Math.min(...parts.map((part) => part.exams)),
        ready: parts.every((part) => part.ready),
        openExam: latest && handedIn < YKI_PARTS.length ? { handedIn } : null,
      }
    }),
  )

  return {
    levels,
    exams: [...exams.entries()].slice(0, RECENT_EXAMS).map(([id, taken]) => ({
      id,
      levelLabel: LEVEL_LABELS[taken[0]!.level as YkiLevel],
      startedAt: taken.at(-1)!.startedAt,
      parts: YKI_PARTS.flatMap((part) => {
        const row = taken.find((candidate) => candidate.part === part)
        return row ? [{ part, attemptId: row.id, status: row.status }] : []
      }),
    })),
  }
}

export async function attemptsOfExam(examId: string): Promise<AttemptRow[]> {
  return db.select().from(ykiAttempts).where(eq(ykiAttempts.examId, examId))
}

export async function latestExam(userId: string, level: YkiLevel): Promise<AttemptRow[]> {
  const [latest] = await db
    .select({ examId: ykiAttempts.examId })
    .from(ykiAttempts)
    .where(
      and(
        eq(ykiAttempts.userId, userId),
        eq(ykiAttempts.level, level),
        isNotNull(ykiAttempts.examId),
      ),
    )
    .orderBy(desc(ykiAttempts.startedAt))
    .limit(1)

  if (!latest?.examId) return []
  return attemptsOfExam(latest.examId)
}

export function deadlineFor(part: YkiPart): Date | null {
  const minutes = BLUEPRINT[part].minutes
  return minutes === null ? null : new Date(Date.now() + minutes * 60 * 1000)
}

async function drawNewTasks(userId: string, level: YkiLevel, part: YkiPart) {
  const pool = await availablePool(level, part)
  const history = await taskHistory(userId, level, part)
  const { drawn, short } = drawTasks(part, pool, history)

  if (short.length > 0) {
    throw new YkiError("This exam is not ready yet.", "YKI_BANK_INSUFFICIENT", 409)
  }
  return drawn
}

async function tasksOfPart(examId: string, part: YkiPart) {
  const source = (await attemptsOfExam(examId)).find((row) => row.part === part)
  return source ? snapshotOf(source) : notFound()
}

export async function startPart(
  userId: string,
  level: YkiLevel,
  part: YkiPart,
  examId: string,
  retakeOf: string | null = null,
) {
  const tasks = retakeOf
    ? await tasksOfPart(retakeOf, part)
    : await drawNewTasks(userId, level, part)

  const [created] = await db
    .insert(ykiAttempts)
    .values({
      userId,
      examId,
      retakeOf,
      level,
      part,
      tasks,
      answers: {},
      deadlineAt: deadlineFor(part),
    })
    .onConflictDoNothing()
    .returning()
  if (created) return created

  const [existing] = await db
    .select()
    .from(ykiAttempts)
    .where(and(eq(ykiAttempts.examId, examId), eq(ykiAttempts.part, part)))
  return existing ?? notFound()
}

export async function startOrContinueExam(
  userId: string,
  level: YkiLevel,
  allowRepeats: boolean,
): Promise<AttemptRow> {
  const taken = await latestExam(userId, level)
  const part = nextPart(taken.map((row) => row.part))
  const live = taken.find((row) => row.status === "in_progress")

  if (live && !expired(live)) return live
  if (live) {
    const closed = await submitAttempt(live.id, userId)
    if (!part) return closed
  }
  if (taken.length > 0 && part) {
    const { examId, retakeOf } = taken[0]!
    return startPart(userId, level, part, examId!, retakeOf)
  }

  await assertWithinLimit(userId, "yki-exam")

  const parts = await readinessFor(level)
  if (!parts.every((entry) => entry.ready)) {
    throw new YkiError("This exam is not ready yet.", "YKI_BANK_INSUFFICIENT", 409)
  }

  if (!allowRepeats) await assertEnoughNewTasks(userId, level)

  const created = await startPart(userId, level, YKI_PARTS[0], randomUUID())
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
