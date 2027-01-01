import PQueue from "p-queue"
import { eq, inArray, desc } from "drizzle-orm"
import { db } from "../database/index.js"
import { jobs, user } from "../database/schema.js"
import { env } from "../config.js"
import { publicReason } from "../llm/failure.js"
import { logDevelopmentEvent } from "../logging.js"
import { jobReport, type JobReport } from "./report.js"

export const JOB_LANES = {
  "taxi-generate": "generate",
  "test-generate": "generate",
  "lecture-extract": "ocr",
  "tutorial-generate": "generate",
  "vocabulary-breakdown": "generate",
  "yki-generate": "generate",
  "tts-synthesize": "voice",
  "yki-audio": "voice",
} as const

export type JobType = keyof typeof JOB_LANES

export type LaneName = (typeof JOB_LANES)[JobType]

export const LANE_DEFAULTS = {
  generate: env.JOB_CONCURRENCY,
  ocr: 3,
  voice: 2,
} satisfies Record<LaneName, number>

const lanes = {
  generate: new PQueue({ concurrency: LANE_DEFAULTS.generate }),
  ocr: new PQueue({ concurrency: LANE_DEFAULTS.ocr }),
  voice: new PQueue({ concurrency: LANE_DEFAULTS.voice }),
} satisfies Record<LaneName, PQueue>

export type LaneSnapshot = {
  lane: LaneName
  concurrency: number
  running: number
  waiting: number
}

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

const LIVE_STATUSES = ["queued", "running"] as const

export const FINISHED_STATUSES = ["done", "failed", "cancelled"] as const

const progress = new Map<string, number>()

const controllers = new Map<string, AbortController>()

export type JobChange = "status" | "progress"

type Listener = (change: JobChange) => void
const listeners = new Map<string, Set<Listener>>()

function announce(userId: string, change: JobChange) {
  for (const listener of listeners.get(userId) ?? []) listener(change)
}

export function watchJobs(userId: string, listener: Listener): () => void {
  const set = listeners.get(userId) ?? new Set<Listener>()
  set.add(listener)
  listeners.set(userId, set)

  return () => {
    set.delete(listener)
    if (set.size === 0) listeners.delete(userId)
  }
}

let afterEnqueue: (() => void) | null = null

export function onJobEnqueued(hook: () => void): void {
  afterEnqueue = hook
}

export type JobContext = {
  jobId: string
  onProgress: (done: number) => void
  signal: AbortSignal
}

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

  void lanes[JOB_LANES[input.type]].add(async () => {
    try {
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

        const status = controller.signal.aborted ? "cancelled" : "done"
        await db
          .update(jobs)
          .set({ status, result: result ?? null, finishedAt: new Date() })
          .where(eq(jobs.id, jobId))
        logDevelopmentEvent(`job.${status}`, { jobId, type: input.type })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        const cancelled = controller.signal.aborted
        await db
          .update(jobs)
          .set({
            status: cancelled ? "cancelled" : "failed",
            error: cancelled ? null : publicReason(error),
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
      progress.delete(jobId)
      controllers.delete(jobId)
      console.error(`[jobs] could not record status for ${input.type} job ${jobId}:`, error)
    }
  })

  logDevelopmentEvent("job.queued", { jobId, type: input.type, label: input.label })
  afterEnqueue?.()
  return { id: jobId, signal: controller.signal }
}

export function announceJobsChanged(userId: string): void {
  announce(userId, "status")
}

export function cancelJob(jobId: string): boolean {
  const controller = controllers.get(jobId)
  if (!controller) return false
  controller.abort()
  return true
}

export type JobOrigin = "app" | "user"

const AUTOMATIC_TYPES = new Set<string>(["tts-synthesize", "lecture-extract"])

export function jobOrigin(type: string): JobOrigin {
  return AUTOMATIC_TYPES.has(type) ? "app" : "user"
}

export type JobView = {
  id: string
  type: string
  origin: JobOrigin
  status: string
  label: string
  total: number
  done: number
  result: unknown
  error: string | null
  report: JobReport
  createdAt: string
  finishedAt: string | null
}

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
    report: jobReport(row),
    createdAt: row.createdAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
  }))
}

export type AdminJobView = JobView & {
  userId: string
  userEmail: string | null
}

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
    report: jobReport(job),
    createdAt: job.createdAt.toISOString(),
    finishedAt: job.finishedAt?.toISOString() ?? null,
    userId: job.userId,
    userEmail: email,
  }))
}

export function progressSnapshot(jobIds: string[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const id of jobIds) {
    const done = progress.get(id)
    if (done !== undefined) out[id] = done
  }
  return out
}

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
