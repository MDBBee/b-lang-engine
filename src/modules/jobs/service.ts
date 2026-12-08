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

/**
 * Cancels one of this user's own jobs.
 *
 * A job belonging to someone else is reported as not found rather than forbidden, so the
 * response never confirms that the id exists — the same rule the lecture and test
 * ownership checks follow.
 *
 * `cancelled: false` means the job had already finished, which is not an error: the tray
 * may well be a second or two behind the job it is showing.
 */
export async function cancelOwnJob(userId: string, jobId: string): Promise<{ cancelled: boolean }> {
  const [row] = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.id, jobId), eq(jobs.userId, userId)))
    .limit(1)

  if (!row) throw new JobError("Job not found", "JOB_NOT_FOUND", 404)

  return { cancelled: cancelJob(jobId) }
}

/**
 * Tells each affected owner's tray that its list changed.
 *
 * Per owner, not per row: deleting six of one user's jobs should wake that user's watchers
 * once. And it is the *owner* who has to be told, not the admin who pressed delete — their
 * tray is the one still showing a row that no longer exists.
 */
function announceOwners(userIds: string[]): void {
  for (const userId of new Set(userIds)) announceJobsChanged(userId)
}

/**
 * Removes finished jobs, whosever they are. **Admin only** — the route enforces that.
 *
 * **A running or queued job is skipped, not deleted.** In this queue the row is the job's
 * life — the SSE list, the progress lookup and the cancel path all read it — so deleting
 * one mid-flight would leave work running that nothing could report on or stop. The caller
 * is told how many were left alone rather than being refused outright, because a selection
 * made a moment ago may well have been finished when the admin ticked it.
 *
 * Deliberately not scoped to the caller: the history this serves lists every user's jobs,
 * so scoping the delete to the admin's own id would silently match nothing and report
 * "deleted 0" for exactly the rows an admin opened this screen to clear.
 */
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

/**
 * Removes every finished job older than `cutoff`. Returns how many went.
 *
 * Takes the cutoff rather than reading the setting itself, so a test can pass a date far
 * in the past and touch only its own backdated rows. Live jobs are left alone however old
 * they are — an "interrupted" row is already `failed`, so a genuinely stuck job is one the
 * queue still holds and must not lose.
 */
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
