import type { Response } from "express"
import { keepAlive } from "../../core/http/keep-alive.js"
import { cancelJob } from "../../core/jobs/queue.js"

export type TutorialRunStage = "collecting" | "generating"

export type TutorialRun = {
  lectureId: string
  userId: string
  stage: TutorialRunStage
  model: string | null
  content: string
  warnings: string[]
  startedAt: string
  subscribers: Set<Response>
  abort: AbortController
  jobId: string | null
  failure: { code: string; message: string } | null
}

const runs = new Map<string, TutorialRun>()

export function getRun(lectureId: string, userId: string): TutorialRun | undefined {
  const run = runs.get(lectureId)
  return run?.userId === userId ? run : undefined
}

export function startRun(lectureId: string, userId: string): TutorialRun {
  const run: TutorialRun = {
    lectureId,
    userId,
    stage: "collecting",
    model: null,
    content: "",
    warnings: [],
    startedAt: new Date().toISOString(),
    subscribers: new Set(),
    abort: new AbortController(),
    jobId: null,
    failure: null,
  }
  runs.set(lectureId, run)
  return run
}

export function snapshot(run: TutorialRun) {
  return {
    stage: run.stage,
    model: run.model,
    content: run.content,
    warnings: run.warnings,
    startedAt: run.startedAt,
  }
}

export function attach(run: TutorialRun, res: Response): void {
  res.setHeader("Content-Type", "text/event-stream")
  res.setHeader("Cache-Control", "no-cache")
  res.setHeader("Connection", "keep-alive")
  keepAlive(res)
  res.flushHeaders()

  send(res, "snapshot", snapshot(run))
  run.subscribers.add(res)
  res.on("close", () => run.subscribers.delete(res))
}

export function setStage(run: TutorialRun, stage: TutorialRunStage, model?: string): void {
  run.stage = stage
  if (model) run.model = model
  broadcast(run, "progress", { stage, model: run.model })
}

export function appendContent(run: TutorialRun, chunk: string): void {
  run.content += chunk
  broadcast(run, "content", { chunk })
}

export function resetContent(run: TutorialRun): void {
  run.content = ""
  broadcast(run, "reset", {})
}

export function addWarning(run: TutorialRun, message: string): void {
  run.warnings.push(message)
  broadcast(run, "warning", { message })
}

export function finishRun(run: TutorialRun, tutorial: unknown): void {
  runs.delete(run.lectureId)
  broadcast(run, "done", { tutorial })
  closeRun(run)
}

export function failRun(
  run: TutorialRun,
  payload: { code: string; message: string; retryable: boolean },
): void {
  runs.delete(run.lectureId)
  run.failure = { code: payload.code, message: payload.message }
  broadcast(run, "error", payload)
  closeRun(run)
}

export function cancelRun(lectureId: string, userId: string): boolean {
  const run = getRun(lectureId, userId)
  if (!run) return false

  runs.delete(lectureId)
  if (run.jobId) cancelJob(run.jobId)
  run.abort.abort()
  broadcast(run, "cancelled", {})
  closeRun(run)
  return true
}

function broadcast(run: TutorialRun, event: string, data: unknown): void {
  for (const res of run.subscribers) send(res, event, data)
}

function closeRun(run: TutorialRun): void {
  for (const res of run.subscribers) res.end()
  run.subscribers.clear()
}

function send(res: Response, event: string, data: unknown): void {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}
