import type { Response } from "express"
import { keepAlive } from "../../core/http/keep-alive.js"
import { cancelJob } from "../../core/jobs/queue.js"

export type TestRunStage = "collecting" | "generating" | "saving"

export type TestRun = {
  userId: string
  stage: TestRunStage
  model: string | null
  done: number
  total: number
  startedAt: string
  subscribers: Set<Response>
  abort: AbortController
  jobId: string | null
}

const runs = new Map<string, TestRun>()

export function getRun(userId: string): TestRun | undefined {
  return runs.get(userId)
}

export function startRun(userId: string, total: number): TestRun {
  if (runs.has(userId)) cancelRun(userId)

  const run: TestRun = {
    userId,
    stage: "collecting",
    model: null,
    done: 0,
    total,
    startedAt: new Date().toISOString(),
    subscribers: new Set(),
    abort: new AbortController(),
    jobId: null,
  }
  runs.set(userId, run)
  return run
}

export function snapshot(run: TestRun) {
  return {
    stage: run.stage,
    model: run.model,
    done: run.done,
    total: run.total,
    startedAt: run.startedAt,
  }
}

export function attach(run: TestRun, res: Response): void {
  res.setHeader("Content-Type", "text/event-stream")
  res.setHeader("Cache-Control", "no-cache")
  res.setHeader("Connection", "keep-alive")
  keepAlive(res)
  res.setHeader("X-Accel-Buffering", "no")
  res.flushHeaders()

  send(res, "snapshot", snapshot(run))
  run.subscribers.add(res)
  res.on("close", () => run.subscribers.delete(res))
}

export function setStage(run: TestRun, stage: TestRunStage, model?: string): void {
  run.stage = stage
  if (model) run.model = model
  broadcast(run, "progress", snapshot(run))
}

export function setDone(run: TestRun, done: number): void {
  if (done === run.done) return
  run.done = done
  broadcast(run, "progress", snapshot(run))
}

export function finishRun(run: TestRun, payload: unknown): void {
  runs.delete(run.userId)
  broadcast(run, "done", payload)
  closeRun(run)
}

export function failRun(run: TestRun, payload: { code: string; message: string }): void {
  runs.delete(run.userId)
  broadcast(run, "error", payload)
  closeRun(run)
}

export function cancelRun(userId: string): boolean {
  const run = runs.get(userId)
  if (!run) return false

  runs.delete(userId)
  run.abort.abort()
  if (run.jobId) cancelJob(run.jobId)
  broadcast(run, "cancelled", {})
  closeRun(run)
  return true
}

function broadcast(run: TestRun, event: string, data: unknown): void {
  for (const res of run.subscribers) send(res, event, data)
}

function closeRun(run: TestRun): void {
  for (const res of run.subscribers) res.end()
  run.subscribers.clear()
}

function send(res: Response, event: string, data: unknown): void {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}
