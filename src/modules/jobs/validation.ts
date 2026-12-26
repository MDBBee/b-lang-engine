import { z } from "zod"

export const jobIdSchema = z.object({ id: z.uuid("A job id must be a uuid") })

export const jobHistoryQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(1000).default(200),
})

export const deleteJobsBodySchema = z.object({
  ids: z.array(z.uuid("A job id must be a uuid")).min(1).max(500),
})

export const retentionBodySchema = z.object({
  days: z.coerce
    .number()
    .int("Give a whole number of days")
    .min(1, "Keep jobs for at least one day")
    .max(365, "A year is the longest this keeps jobs"),
})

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
    sttSlots: slot(4, "Simultaneous transcription").optional(),
  })
  .refine((body) => Object.keys(body).length > 0, {
    message: "Give at least one setting to change",
  })
