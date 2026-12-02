import { and, eq } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { jobs } from "../../core/database/schema.js"
import { cancelJob } from "../../core/jobs/queue.js"

export class JobError extends Error {
  constructor(message: string, readonly code: string, readonly status = 400) {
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
