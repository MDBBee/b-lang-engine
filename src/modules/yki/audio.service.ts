import { and, eq, isNull, or } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { ykiTasks } from "../../core/database/schema.js"
import { storeFinnishAudio } from "../../core/tts/cache.js"
import { failureCause } from "../../core/jobs/report.js"
import { logDevelopmentEvent } from "../../core/logging.js"
import { ttsVoiceFor } from "../settings/service.js"
import {
  needsAudio,
  PART_LABELS,
  type YkiLevel,
  type YkiPart,
  type YkiTaskType,
} from "./blueprint.js"
import { YkiError } from "./errors.js"

type Content = Record<string, unknown>

export function spokenTexts(part: YkiPart, taskType: YkiTaskType, content: Content): string[] {
  if (part === "listening") {
    return (content.segments as Content[]).map((segment) => segment.passage as string)
  }

  if (taskType === "dialogue") {
    const turns = (content.turns as Content[]).map((turn) => turn.partnerLine as string)
    return [...turns, content.closingLine as string]
  }

  return []
}

export async function ensureTaskAudio(taskId: string, userId: string): Promise<string[]> {
  const [task] = await db.select().from(ykiTasks).where(eq(ykiTasks.id, taskId)).limit(1)
  if (!task) throw new YkiError("That task no longer exists.", "YKI_TASK_NOT_FOUND", 404)

  const part = task.part as YkiPart
  const taskType = task.taskType as YkiTaskType
  if (!needsAudio(part, taskType)) {
    throw new YkiError("That task has nothing to read aloud.", "YKI_TASK_HAS_NO_AUDIO", 400)
  }

  const texts = spokenTexts(part, taskType, task.content as Content)
  const voice = await ttsVoiceFor(userId)

  const keys: string[] = []
  for (const text of texts) {
    keys.push(await storeFinnishAudio(text, voice))
  }

  await db.update(ykiTasks).set({ audioKeys: keys }).where(eq(ykiTasks.id, taskId))
  return keys
}

export async function tryTaskAudio(taskId: string, userId: string): Promise<string | null> {
  try {
    await ensureTaskAudio(taskId, userId)
    return null
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    logDevelopmentEvent("yki.audio_failed", { taskId, message: reason })
    return reason
  }
}

export async function tasksMissingAudio(level: YkiLevel) {
  return db
    .select({ id: ykiTasks.id, part: ykiTasks.part, title: ykiTasks.title })
    .from(ykiTasks)
    .where(
      and(
        eq(ykiTasks.level, level),
        isNull(ykiTasks.audioKeys),
        or(eq(ykiTasks.part, "listening"), eq(ykiTasks.taskType, "dialogue")),
      ),
    )
}

export async function recordMissingAudio(
  userId: string,
  tasks: Awaited<ReturnType<typeof tasksMissingAudio>>,
  options: { onProgress: (done: number) => void; signal: AbortSignal },
) {
  let recorded = 0
  const failures: { item: string; reason: string }[] = []

  for (const [index, task] of tasks.entries()) {
    if (options.signal.aborted) break
    const reason = await tryTaskAudio(task.id, userId)
    if (reason) {
      failures.push({
        item: `${PART_LABELS[task.part as YkiPart]} recording: ${task.title}`,
        reason,
      })
      if (["quota", "credits"].includes(failureCause(reason))) break
    } else {
      recorded += 1
    }
    options.onProgress(index + 1)
  }

  if (recorded === 0 && failures[0]) {
    throw new YkiError(failures[0].reason, "YKI_AUDIO_FAILED", 502)
  }
  return { recorded, failures }
}
