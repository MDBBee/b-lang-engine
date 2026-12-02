import { z } from "zod"

export const jobIdSchema = z.object({ id: z.string().uuid("A job id must be a uuid") })

/**
 * How many jobs the history returns.
 *
 * A ceiling rather than none: one deliberate query per dialog open is cheap, an unbounded
 * one is not. The tray does not use this — it reads the fixed 30 of `GET /api/jobs`,
 * because the SSE stream re-runs that query on every status change.
 */
export const jobHistoryQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(1000).default(200),
})

/** Ids to delete. Capped so one request cannot ask for an unbounded delete. */
export const deleteJobsBodySchema = z.object({
  ids: z.array(z.string().uuid("A job id must be a uuid")).min(1).max(500),
})

/**
 * How many days finished jobs are kept.
 *
 * Floored at 1, because 0 would delete a job the moment it finished and leave an admin
 * wondering where the history went. The ceiling is a year — past that the setting is not
 * really retention any more, and the table should not be asked to hold it.
 */
export const retentionBodySchema = z.object({
  days: z.coerce
    .number()
    .int("Give a whole number of days")
    .min(1, "Keep jobs for at least one day")
    .max(365, "A year is the longest this keeps jobs"),
})
