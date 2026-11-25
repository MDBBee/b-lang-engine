import type { Response } from "express"

/**
 * Live tutorial generations, keyed by lecture.
 *
 * A run outlives the request that started it: the student can leave the workspace, come
 * back, and attach to the same run, which replays the checkpoint accumulated so far and
 * then follows along. The generation itself never depends on a listener being present.
 *
 * Held in memory on purpose. A run is only meaningful while the process driving the model
 * is alive, so an engine restart ends it rather than leaving a stale row claiming to be
 * in progress. The finished lesson is already durable — it is written to `tutorials`
 * before the run reports `done`.
 */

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
  /** Aborts the model stream when the student cancels the run. */
  abort: AbortController
}

const runs = new Map<string, TutorialRun>()

/** The run for this lecture, only for the student who owns it. */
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
  }
  runs.set(lectureId, run)
  return run
}

/**
 * Everything a late subscriber needs to draw the panel as it stands: which stage the run
 * is in, the text produced so far, and the warnings already shown to whoever was
 * watching. Sent as the first frame of every attachment.
 */
export function snapshot(run: TutorialRun) {
  return {
    stage: run.stage,
    model: run.model,
    content: run.content,
    warnings: run.warnings,
    startedAt: run.startedAt,
  }
}

/** Opens an SSE response on this run: the checkpoint first, then live events. */
export function attach(run: TutorialRun, res: Response): void {
  res.setHeader("Content-Type", "text/event-stream")
  res.setHeader("Cache-Control", "no-cache")
  res.setHeader("Connection", "keep-alive")
  // The first model token can be seconds away, so the stream is opened now rather than
  // on the first write — the browser renders the snapshot while the model thinks.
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
  broadcast(run, "error", payload)
  closeRun(run)
}

/**
 * Ends the run at the student's request: the model stream is aborted so the generation
 * stops costing credits, and the saved lesson — if there is one — is left untouched.
 * Returns false when there was nothing to cancel.
 */
export function cancelRun(lectureId: string, userId: string): boolean {
  const run = getRun(lectureId, userId)
  if (!run) return false

  runs.delete(lectureId)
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

/**
 * A write to a subscriber whose browser has gone is a no-op rather than an error, so a
 * departed listener needs no special handling here.
 */
function send(res: Response, event: string, data: unknown): void {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}
