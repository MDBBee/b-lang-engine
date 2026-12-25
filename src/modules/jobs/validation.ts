import { z } from "zod"

export const jobIdSchema = z.object({ id: z.uuid("A job id must be a uuid") })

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
  ids: z.array(z.uuid("A job id must be a uuid")).min(1).max(500),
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

/**
 * A queue setting: a whole number, or null to go back to the environment default.
 *
 * Ceilings are deliberately low and differ by field. The lanes bound waiting rather than
 * spending, so a high `generate` is merely optimistic — but `parserWorkers` is the memory
 * lever for the whole instance, measured at ~440 MiB for one worker and ~705 MiB for two,
 * and an instance killed for exceeding its memory takes authentication and every running
 * job with it. 8 is already far past what any plan this runs on can hold.
 */
const slot = (max: number, label: string) =>
  z
    .number()
    .int(`${label} must be a whole number`)
    .min(1, `${label} must be at least 1`)
    .max(max, `${label} cannot be more than ${max}`)
    .nullable()

export const queueSettingsBodySchema = z
  .object({
    jobGenerateConcurrency: slot(64, "The generation limit").optional(),
    jobOcrConcurrency: slot(16, "The extraction limit").optional(),
    jobVoiceConcurrency: slot(16, "The speech limit").optional(),
    parserWorkers: slot(8, "Parser workers").optional(),
    ttsThreads: slot(8, "Speech threads").optional(),
    voiceSlots: slot(16, "Simultaneous speech").optional(),
    // 4 rather than 16: one decode claims ~660 MB of arena on top of the ~700 MB the
    // weights hold, so this ceiling is memory in the same way `parserWorkers` is.
    sttSlots: slot(4, "Simultaneous transcription").optional(),
  })
  // Partial, so the panel saves one field without overwriting the rest — but an empty
  // body is a no-op the caller did not mean, and answering 200 to it would look like a
  // save that silently did nothing.
  .refine((body) => Object.keys(body).length > 0, {
    message: "Give at least one setting to change",
  })
