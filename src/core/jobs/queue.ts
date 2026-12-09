/**
 * The one place demanding work is run.
 *
 * A caller writes a `jobs` row and hands over a function; the request returns straight
 * away. The job's life is then the row, not the socket that started it — which is the
 * whole point: `taxi-exam` used to abort its model calls when the browser navigated away,
 * and `tests` kept its state in a Map that a restart erased.
 *
 * **In-process on purpose.** Enqueueing is a function call, so nothing ever polls a
 * database or a broker asking whether work has arrived. An idle app does no work at all,
 * which matters on a serverless Postgres that bills for staying awake. The cost of that
 * choice is in `recoverInterruptedJobs` below: a restart loses the queue, because the
 * functions only ever existed in memory. An external queue is needed the day the worker
 * runs on different hardware from the API, and not before.
 */
import PQueue from "p-queue"
import { eq, inArray, desc } from "drizzle-orm"
import { db } from "../database/index.js"
import { jobs, user } from "../database/schema.js"
import { env } from "../config.js"
import { logDevelopmentEvent } from "../logging.js"

/**
 * Which lane each kind of job runs in.
 *
 * Lanes exist because the limit depends on what the work *waits on*, not on how many jobs
 * there are. Generations wait on OpenRouter, so many can be in flight for the price of
 * some memory. OCR and speech burn real CPU and have to be rationed.
 */
export const JOB_LANES = {
  "taxi-generate": "generate",
  "test-generate": "generate",
  "lecture-extract": "ocr",
  "tutorial-generate": "generate",
  "tts-synthesize": "voice",
} as const

export type JobType = keyof typeof JOB_LANES

export type LaneName = (typeof JOB_LANES)[JobType]

/**
 * What each lane runs at when nothing has configured it.
 *
 * Exported because an admin may now override these in `app_settings`, and a blank field
 * there has to be able to say what it falls back to. Keeping the numbers in one place is
 * what stops the settings panel showing a default the queue is not actually using.
 */
export const LANE_DEFAULTS = {
  /** Waiting on OpenRouter. Bounded by memory and the model's rate limit. */
  generate: env.JOB_CONCURRENCY,
  /**
   * Extraction. The real ceiling is the parser worker processes, which each parse holds
   * for its duration, so this bound only decides how many wait in line.
   */
  ocr: 3,
  /** Synthesis is genuinely CPU-bound; this caps cores, with TTS_THREADS each. */
  voice: 2,
} satisfies Record<LaneName, number>

const lanes = {
  generate: new PQueue({ concurrency: LANE_DEFAULTS.generate }),
  ocr: new PQueue({ concurrency: LANE_DEFAULTS.ocr }),
  voice: new PQueue({ concurrency: LANE_DEFAULTS.voice }),
} satisfies Record<LaneName, PQueue>

export type LaneSnapshot = {
  lane: LaneName
  /** How many may run at once. */
  concurrency: number
  /** Running right now. */
  running: number
  /** Waiting for a slot. */
  waiting: number
}

/**
 * What each lane is doing right now, for the admin queue panel.
 *
 * Read straight off the live `PQueue` objects, so it costs no query and is always the
 * truth rather than a count derived from job rows — a row says `running`, but only the
 * lane knows whether that job holds a slot or is still waiting for one.
 *
 * `running` is a count of lane slots, not of work in flight. Extraction holds its slot
 * while it waits for one of the `LITEPARSE_POOL_SIZE` parser processes, so an `ocr`
 * figure above that number includes parses that have not begun.
 */
/**
 * Changes how many jobs a lane runs at once, now, without a restart.
 *
 * `PQueue` lets its concurrency be raised or lowered on a live queue: raising it starts
 * waiting jobs immediately, and lowering it never interrupts work already running — the
 * extra jobs simply finish and no replacement starts until the count is back under the
 * new limit. That is what makes an admin control over these safe to offer at all.
 *
 * Takes the lane rather than the job type, because the lanes are the unit the limit
 * belongs to: three job types share `generate`, and bounding them separately would be a
 * promise this queue cannot keep.
 */
export function setLaneConcurrency(lane: LaneName, concurrency: number): void {
  lanes[lane].concurrency = concurrency
}

export function laneSnapshots(): LaneSnapshot[] {
  return (Object.keys(lanes) as LaneName[]).map((lane) => ({
    lane,
    concurrency: lanes[lane].concurrency,
    running: lanes[lane].pending,
    waiting: lanes[lane].size,
  }))
}

/** Statuses a job can still move on from. */
const LIVE_STATUSES = ["queued", "running"] as const

/**
 * Statuses whose row may be removed.
 *
 * A live job's row *is* the job here — the SSE list, the progress lookup and the cancel
 * path all read it — so deleting one mid-flight would leave work running that nothing
 * could report on or stop. Shared by the admin delete and by retention cleanup, so the
 * two cannot come to disagree about what is safe to remove.
 */
export const FINISHED_STATUSES = ["done", "failed", "cancelled"] as const

/**
 * Live progress, in memory only.
 *
 * A twenty-question generation ticks twenty times; persisting each tick would be twenty
 * round trips that keep the database awake for a number that a restart invalidates
 * anyway. The row records start and finish; this records "7 of 20, right now".
 */
const progress = new Map<string, number>()

/** Lets a job be cancelled, and lets the model call stop rather than write to a dead socket. */
const controllers = new Map<string, AbortController>()

/**
 * Why a watcher is being woken.
 *
 * This distinction is what keeps the database out of the hot path. A status change means
 * the rows have to be read again; a progress tick is already in memory and needs no query
 * at all. Without it a twenty-question generation would issue twenty selects, which is
 * the very chatter an in-process queue exists to avoid.
 */
export type JobChange = "status" | "progress"

type Listener = (change: JobChange) => void
const listeners = new Map<string, Set<Listener>>()

function announce(userId: string, change: JobChange) {
  for (const listener of listeners.get(userId) ?? []) listener(change)
}

/** Subscribe to this user's job changes. Returns the unsubscribe. */
export function watchJobs(userId: string, listener: Listener): () => void {
  const set = listeners.get(userId) ?? new Set<Listener>()
  set.add(listener)
  listeners.set(userId, set)

  return () => {
    set.delete(listener)
    if (set.size === 0) listeners.delete(userId)
  }
}

/**
 * Something to do after a job is queued, registered once at boot.
 *
 * A hook rather than a direct call because the only thing that wants it — retention
 * cleanup — reads a setting and so belongs to the jobs *module*, while this file is core
 * infrastructure. Core must not import a feature, so the feature announces itself instead.
 */
let afterEnqueue: (() => void) | null = null

export function onJobEnqueued(hook: () => void): void {
  afterEnqueue = hook
}

export type JobContext = {
  jobId: string
  /** Report how many steps are done, for the tray's progress bar. */
  onProgress: (done: number) => void
  /** Aborts when the job is cancelled, so model calls stop instead of running on. */
  signal: AbortSignal
}

/**
 * Records the job, puts it in its lane, and returns immediately.
 *
 * `work` runs later, and its resolved value is stored as the job's result — whatever the
 * caller needs to act on it afterwards, such as the id of the thing that got created.
 */
export async function enqueueJob(
  input: { userId: string; type: JobType; label: string; total?: number },
  work: (context: JobContext) => Promise<unknown>,
): Promise<{ id: string; signal: AbortSignal }> {
  const [row] = await db
    .insert(jobs)
    .values({
      userId: input.userId,
      type: input.type,
      label: input.label,
      total: input.total ?? 0,
    })
    .returning({ id: jobs.id })

  const jobId = row!.id
  const controller = new AbortController()
  controllers.set(jobId, controller)
  announce(input.userId, "status")

  // Not awaited: the point is that the caller's request returns now. Failures are
  // recorded on the row, so nothing is lost by ignoring the promise.
  //
  // **Everything inside is wrapped**, not just `work`. The status writes below are
  // database calls too, and this promise is discarded with `void` — so a rejection from
  // one of them was an unhandled rejection, which Node answers by exiting the process.
  // That took the whole engine down, every other running job with it. The bookkeeping
  // writes are now inside a guard of their own, and the lane callback cannot reject.
  void lanes[JOB_LANES[input.type]].add(async () => {
    try {
      // Cancelled while it was still waiting for a lane slot. Without this the work would
      // start anyway: an AbortSignal that has *already* aborted never fires a listener, so
      // `work` would attach its handler and then run to completion regardless. Jobs do sit
      // waiting whenever a lane is full, so this is the common case, not an edge one.
      if (controller.signal.aborted) {
        await db
          .update(jobs)
          .set({ status: "cancelled", finishedAt: new Date() })
          .where(eq(jobs.id, jobId))
        controllers.delete(jobId)
        announce(input.userId, "status")
        logDevelopmentEvent("job.cancelled_before_start", { jobId, type: input.type })
        return
      }

      await db
        .update(jobs)
        .set({ status: "running", startedAt: new Date() })
        .where(eq(jobs.id, jobId))
      announce(input.userId, "status")

      try {
        const result = await work({
          jobId,
          onProgress: (done) => {
            progress.set(jobId, done)
            announce(input.userId, "progress")
          },
          signal: controller.signal,
        })

        await db
          .update(jobs)
          .set({ status: "done", result: result ?? null, finishedAt: new Date() })
          .where(eq(jobs.id, jobId))
        logDevelopmentEvent("job.done", { jobId, type: input.type })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        // A cancelled job did not go wrong, so it is not reported as failed — the tray
        // should show "you stopped this", not an error the user might try to diagnose.
        const cancelled = controller.signal.aborted
        await db
          .update(jobs)
          .set({
            status: cancelled ? "cancelled" : "failed",
            error: cancelled ? null : message,
            finishedAt: new Date(),
          })
          .where(eq(jobs.id, jobId))
        logDevelopmentEvent(cancelled ? "job.cancelled" : "job.failed", {
          jobId,
          type: input.type,
          error: message,
        })
      } finally {
        progress.delete(jobId)
        controllers.delete(jobId)
        announce(input.userId, "status")
      }
    } catch (error) {
      // Only the bookkeeping writes reach here — the work's own failure is handled above.
      // Nothing is left to record it with, since recording is what just failed, so the
      // row stays as it was and the boot reconcile will mark it interrupted. In-memory
      // state is still released, or a cancelled job would hold its controller forever.
      progress.delete(jobId)
      controllers.delete(jobId)
      console.error(`[jobs] could not record status for ${input.type} job ${jobId}:`, error)
    }
  })

  logDevelopmentEvent("job.queued", { jobId, type: input.type, label: input.label })
  // Never awaited, and throttled by the hook itself: enqueueing must stay a write and a
  // return, not a write and a sweep.
  afterEnqueue?.()
  // The signal comes back as well as the id, because a caller that drives a stream has to
  // react to a cancel **before** its work starts. A listener attached inside `work` is
  // never attached at all for a job cancelled while it waits for a lane slot — and
  // waiting is the ordinary case now that an admin can lower a lane's limit.
  return { id: jobId, signal: controller.signal }
}

/**
 * Tells this user's watchers the list has changed.
 *
 * For changes that do not come from the queue itself — rows deleted from the history, for
 * one. Without it the tray would keep showing jobs that no longer exist until some other
 * job happened to change status.
 */
export function announceJobsChanged(userId: string): void {
  announce(userId, "status")
}

/** Stops a running job. Returns false if it already finished or was never here. */
export function cancelJob(jobId: string): boolean {
  const controller = controllers.get(jobId)
  if (!controller) return false
  controller.abort()
  return true
}

/** Who set a job going: the user, or the app of its own accord. */
export type JobOrigin = "app" | "user"

/**
 * Types the app starts by itself, as a consequence of something else the user did.
 *
 * The difference matters to the user, not to the queue: work they asked for may announce
 * itself when it finishes, work the app decided to do on its own must wait quietly in the
 * tray to be looked at. Warming a generated test's audio is the app's own idea — the user
 * asked for a test, not for a recording.
 *
 * Derived from the type rather than stored on the row, because today each type has exactly
 * one enqueue site, so the type already carries the answer. A column is what this needs the
 * day one type is started both ways.
 */
const AUTOMATIC_TYPES = new Set<string>(["tts-synthesize", "lecture-extract"])

export function jobOrigin(type: string): JobOrigin {
  return AUTOMATIC_TYPES.has(type) ? "app" : "user"
}

export type JobView = {
  id: string
  type: string
  /** Whether the user started this, or the app did. Decides how loudly it is reported. */
  origin: JobOrigin
  status: string
  label: string
  total: number
  done: number
  result: unknown
  error: string | null
  createdAt: string
  finishedAt: string | null
}

/** This user's recent jobs, newest first, with live progress merged in. */
export async function listJobs(userId: string, limit = 30): Promise<JobView[]> {
  const rows = await db
    .select()
    .from(jobs)
    .where(eq(jobs.userId, userId))
    .orderBy(desc(jobs.createdAt))
    .limit(limit)

  return rows.map((row) => ({
    id: row.id,
    type: row.type,
    origin: jobOrigin(row.type),
    status: row.status,
    label: row.label,
    total: row.total,
    done: progress.get(row.id) ?? 0,
    result: row.result ?? null,
    error: row.error,
    createdAt: row.createdAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
  }))
}

/** A job as an admin sees it: the same row, plus whose it is. */
export type AdminJobView = JobView & {
  userId: string
  /** Null only if the row outlived its user, which the cascade should prevent. */
  userEmail: string | null
}

/**
 * Every user's recent jobs, newest first. **Admin only** — the route enforces that.
 *
 * Separate from `listJobs` rather than a flag on it, because that one runs again on every
 * status change for every connected tray: joining `user` there would charge all of them
 * for a column only this screen shows.
 */
export async function listAllJobs(limit = 500): Promise<AdminJobView[]> {
  const rows = await db
    .select({ job: jobs, email: user.email })
    .from(jobs)
    .leftJoin(user, eq(jobs.userId, user.id))
    .orderBy(desc(jobs.createdAt))
    .limit(limit)

  return rows.map(({ job, email }) => ({
    id: job.id,
    type: job.type,
    origin: jobOrigin(job.type),
    status: job.status,
    label: job.label,
    total: job.total,
    done: progress.get(job.id) ?? 0,
    result: job.result ?? null,
    error: job.error,
    createdAt: job.createdAt.toISOString(),
    finishedAt: job.finishedAt?.toISOString() ?? null,
    userId: job.userId,
    userEmail: email,
  }))
}

/**
 * Live progress for these job ids, straight from memory.
 *
 * Lets a progress tick reach the browser without a query: the caller already holds the
 * row set from its last read and only needs the moving numbers.
 */
export function progressSnapshot(jobIds: string[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const id of jobIds) {
    const done = progress.get(id)
    if (done !== undefined) out[id] = done
  }
  return out
}

/**
 * Marks every unfinished job as interrupted, once, at boot.
 *
 * Nothing is retried. The work only ever existed as a function in the previous process,
 * so neither a `running` nor a `queued` job can be resumed — and re-running a generation
 * that was eight minutes in would pay the model twice and risk writing its output twice.
 * The honest move is to say so and let the user start it again. `tsx watch` restarts on
 * every save, so in development this runs often.
 */
export async function recoverInterruptedJobs(): Promise<number> {
  const stranded = await db
    .update(jobs)
    .set({ status: "failed", error: "interrupted", finishedAt: new Date() })
    .where(inArray(jobs.status, [...LIVE_STATUSES]))
    .returning({ id: jobs.id })

  if (stranded.length > 0) {
    logDevelopmentEvent("job.interrupted_on_boot", { count: stranded.length })
  }
  return stranded.length
}
