import type { Response } from "express"
import { cancelJob } from "../../core/jobs/queue.js"

/**
 * Live test generations, one per student.
 *
 * Mirrors `tutorials/runs.ts` deliberately, so the two generation surfaces behave the
 * same way: an SSE stream that opens before the model answers, a snapshot first frame,
 * and a cancel that aborts the model call rather than only closing the socket.
 *
 * Keyed by user rather than by lecture, because the test does not exist yet while it is
 * being generated — there is no row to key on until the run finishes. One generation at
 * a time per student is also what the dialog allows.
 *
 * Held in memory: a run is only meaningful while the process driving the model is alive.
 */

export type TestRunStage = "collecting" | "generating" | "saving"

export type TestRun = {
  userId: string
  stage: TestRunStage
  model: string | null
  /** Questions finished so far, counted out of the stream as it arrives. */
  done: number
  total: number
  startedAt: string
  subscribers: Set<Response>
  /** Aborts the model stream when the student cancels the run. */
  abort: AbortController
  /**
   * The `jobs` row driving this run, once it is queued.
   *
   * Null for the moment between `startRun` and the enqueue returning. Cancelling needs it
   * so that stopping the run from the page also stops the job, rather than leaving a row
   * that reports work nothing is doing any more.
   */
  jobId: string | null
}

const runs = new Map<string, TestRun>()

export function getRun(userId: string): TestRun | undefined {
  return runs.get(userId)
}

export function startRun(userId: string, total: number): TestRun {
  // A second generation replaces the first. Routed through `cancelRun` rather than
  // aborting the controller directly, because the old run now owns a queued job: aborting
  // only the model stream would leave that job to start later against a dead signal and
  // record itself failed. This also tells anyone still watching the old run that it ended.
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

/** Everything a subscriber needs to draw the panel as it stands. */
export function snapshot(run: TestRun) {
  return {
    stage: run.stage,
    model: run.model,
    done: run.done,
    total: run.total,
    startedAt: run.startedAt,
  }
}

/** Opens an SSE response on this run: the snapshot first, then live events. */
export function attach(run: TestRun, res: Response): void {
  res.setHeader("Content-Type", "text/event-stream")
  res.setHeader("Cache-Control", "no-cache")
  res.setHeader("Connection", "keep-alive")
  res.setHeader("X-Accel-Buffering", "no")
  // The first model token can be seconds away, so the stream opens now rather than on
  // the first write — the browser draws the panel while the model thinks.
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

/**
 * How many questions have arrived whole.
 *
 * A retry starts the array again, so this is set rather than incremented — the bar
 * going back is honest about what happened.
 */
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

/**
 * Ends the run at the student's request: the model stream is aborted so the generation
 * stops costing credits, and no test is saved. Returns false when there was nothing to
 * cancel, which the route answers with a 404.
 */
export function cancelRun(userId: string): boolean {
  const run = runs.get(userId)
  if (!run) return false

  runs.delete(userId)
  run.abort.abort()
  // The other half of the cancel. The job's signal aborts this run, and this aborts the
  // job — without both directions a tray Cancel would leave the model streaming and
  // billing, or a page Cancel would record the job as finished work.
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

/** A write to a departed browser is a no-op rather than an error. */
function send(res: Response, event: string, data: unknown): void {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}
