import { and, eq, inArray, lt } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { jobs } from "../../core/database/schema.js"
import { announceJobsChanged, cancelJob, FINISHED_STATUSES } from "../../core/jobs/queue.js"
import { logDevelopmentEvent } from "../../core/logging.js"

export class JobError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status = 400,
  ) {
    super(message)
    this.name = "JobError"
  }
}

export async function cancelOwnJob(userId: string, jobId: string): Promise<{ cancelled: boolean }> {
  const [row] = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.id, jobId), eq(jobs.userId, userId)))
    .limit(1)

  if (!row) throw new JobError("Job not found", "JOB_NOT_FOUND", 404)

  return { cancelled: cancelJob(jobId) }
}

function announceOwners(userIds: string[]): void {
  for (const userId of new Set(userIds)) announceJobsChanged(userId)
}

export async function deleteJobsAsAdmin(
  ids: string[],
): Promise<{ deleted: number; skipped: number }> {
  const found = await db
    .select({ id: jobs.id, status: jobs.status, userId: jobs.userId })
    .from(jobs)
    .where(inArray(jobs.id, ids))

  const finished: readonly string[] = FINISHED_STATUSES
  const removable = found.filter((row) => finished.includes(row.status))

  if (removable.length > 0) {
    await db.delete(jobs).where(
      inArray(
        jobs.id,
        removable.map((row) => row.id),
      ),
    )
    announceOwners(removable.map((row) => row.userId))
  }

  return { deleted: removable.length, skipped: found.length - removable.length }
}

export async function deleteJobsOlderThan(cutoff: Date): Promise<number> {
  const removed = await db
    .delete(jobs)
    .where(and(inArray(jobs.status, [...FINISHED_STATUSES]), lt(jobs.createdAt, cutoff)))
    .returning({ userId: jobs.userId })

  if (removed.length > 0) {
    announceOwners(removed.map((row) => row.userId))
    logDevelopmentEvent("job.retention_cleanup", {
      removed: removed.length,
      cutoff: cutoff.toISOString(),
    })
  }

  return removed.length
}
