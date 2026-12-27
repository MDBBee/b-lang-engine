import { z } from "zod"
import {
  LIMIT_ACTIVITIES,
  LIMIT_WINDOWS,
  MAX_RECORDING_SECONDS_CEILING,
  MAX_UPLOAD_MB_CEILING,
  UPLOAD_ACTIVITY,
  USER_LIMIT_ACTIVITIES,
} from "../../core/limits/activities.js"

export const roleLimitSchema = z.object({
  role: z.enum(["user", "pro"]),
  activity: z.enum(LIMIT_ACTIVITIES),
  maxCount: z.number().int().min(0).max(100000).nullable(),
  window: z.enum(LIMIT_WINDOWS),
})

export type RoleLimitInput = z.infer<typeof roleLimitSchema>

export const roleLimitsSchema = z.object({
  role: z.enum(["user", "pro"]),
  window: z.enum(LIMIT_WINDOWS),
  limits: z.partialRecord(z.enum(LIMIT_ACTIVITIES), z.number().int().min(0).max(100000).nullable()),
})

export type RoleLimitsInput = z.infer<typeof roleLimitsSchema>

export const uploadCapSchema = z.object({
  maxUploadMb: z.number().int().min(1).max(MAX_UPLOAD_MB_CEILING),
})

export type UploadCapInput = z.infer<typeof uploadCapSchema>

export const recordingCapSchema = z.object({
  maxRecordingSeconds: z.number().int().min(10).max(MAX_RECORDING_SECONDS_CEILING),
})

export type RecordingCapInput = z.infer<typeof recordingCapSchema>

export const userLimitsSchema = z
  .object({
    userId: z.string().min(1),
    window: z.enum(LIMIT_WINDOWS).optional(),
    limits: z.record(
      z.enum(USER_LIMIT_ACTIVITIES),
      z.number().int().min(0).max(100000).nullable().optional(),
    ),
  })
  .superRefine((input, ctx) => {
    const upload = input.limits[UPLOAD_ACTIVITY]
    if (upload === undefined) return

    if (upload === null || upload < 1 || upload > MAX_UPLOAD_MB_CEILING) {
      ctx.addIssue({
        code: "custom",
        path: ["limits", UPLOAD_ACTIVITY],
        message: `An upload override must be between 1 and ${MAX_UPLOAD_MB_CEILING} MB, or left unset to use the app-wide figure.`,
      })
    }
  })

export type UserLimitsInput = z.infer<typeof userLimitsSchema>
