import { randomUUID } from "node:crypto"
import { db } from "../../core/database/index.js"
import { ykiAttempts } from "../../core/database/schema.js"
import {
  attemptFor,
  attemptsOfExam,
  deadlineFor,
  latestExam,
  startPart,
  type AttemptRow,
} from "./attempts.service.js"
import { YKI_PARTS, type YkiLevel, type YkiPart } from "./blueprint.js"
import { YkiError } from "./errors.js"

export function examFinished(taken: { status: string }[]): boolean {
  return taken.length === YKI_PARTS.length && taken.every((row) => row.status !== "in_progress")
}

export async function retakePart(id: string, userId: string): Promise<AttemptRow> {
  const source = await attemptFor(id, userId)
  if (source.status === "in_progress") {
    throw new YkiError("Hand this part in before you retake it.", "YKI_ATTEMPT_OPEN", 409)
  }

  const [created] = await db
    .insert(ykiAttempts)
    .values({
      userId,
      level: source.level,
      part: source.part,
      tasks: source.tasks,
      answers: {},
      deadlineAt: deadlineFor(source.part as YkiPart),
    })
    .returning()
  return created!
}

export async function retakeExam(id: string, userId: string): Promise<AttemptRow> {
  const source = await attemptFor(id, userId)
  const level = source.level as YkiLevel

  if (!source.examId || !examFinished(await attemptsOfExam(source.examId))) {
    throw new YkiError("Finish all four parts before you retake the exam.", "YKI_EXAM_OPEN", 409)
  }

  const latest = await latestExam(userId, level)
  if (!examFinished(latest)) {
    throw new YkiError(
      "You already have an open exam at this level. Finish it first.",
      "YKI_EXAM_OPEN",
      409,
    )
  }

  return startPart(userId, level, YKI_PARTS[0], randomUUID(), source.examId)
}
