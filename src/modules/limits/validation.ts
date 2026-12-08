import { z } from "zod"
import {
  LIMIT_ACTIVITIES,
  LIMIT_WINDOWS,
  MAX_UPLOAD_MB_CEILING,
  UPLOAD_ACTIVITY,
  USER_LIMIT_ACTIVITIES,
} from "../../core/limits/activities.js"

/**
 * One cap: a role, an activity, how many, and over what window.
 *
 * `admin` is not in the role enum. An admin is never limited, so accepting a row for one
 * would store a cap that nothing enforces — a setting that silently does nothing is worse
 * than a refusal.
 *
 * `maxCount: null` clears the cap. 0 is allowed and means the activity is switched off
 * for that role, which is a real thing an admin might want.
 */
export const roleLimitSchema = z.object({
  role: z.enum(["user", "pro"]),
  activity: z.enum(LIMIT_ACTIVITIES),
  maxCount: z.number().int().min(0).max(100000).nullable(),
  window: z.enum(LIMIT_WINDOWS),
})

export type RoleLimitInput = z.infer<typeof roleLimitSchema>

/**
 * One role's whole row: every activity's cap, over the one window they share.
 *
 * The panel saves a row at a time — three numbers, one window, one button — so this is
 * the unit the route takes. A per-activity window is still what the table stores, and
 * nothing here stops an admin setting those apart through `setRoleLimit`; the UI simply
 * does not offer three windows where one reads better.
 */
export const roleLimitsSchema = z.object({
  role: z.enum(["user", "pro"]),
  window: z.enum(LIMIT_WINDOWS),
  limits: z.record(z.enum(LIMIT_ACTIVITIES), z.number().int().min(0).max(100000).nullable()),
})

export type RoleLimitsInput = z.infer<typeof roleLimitsSchema>

/**
 * The app-wide upload size cap, in megabytes.
 *
 * Bounded by `MAX_UPLOAD_MB_CEILING` rather than left open: the extraction pipeline holds
 * the whole file in memory, so an admin typing 5000 here would be configuring a crash.
 * The floor is 1 — 0 would switch uploading off through a field that does not say so.
 */
export const uploadCapSchema = z.object({
  maxUploadMb: z.number().int().min(1).max(MAX_UPLOAD_MB_CEILING),
})

export type UploadCapInput = z.infer<typeof uploadCapSchema>

/**
 * One user's overrides, as the admin panel saves them.
 *
 * Three states per activity, and `.optional().nullable()` is how all three are said in
 * one field: **absent** inherits the role's cap (the row is deleted), **null** is an
 * explicit unlimited, and a **number** is their own cap. A role row cannot express the
 * middle one, which is why this table exists.
 *
 * `window` is optional because a payload that only moves `upload-mb` has no rate to
 * describe; the counted activities fall back to `day`.
 */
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

    // The size cap has only two states, not three: a number, or absent meaning "use the
    // app-wide figure". `null` would be stored as "unlimited" and then read back by
    // `uploadCapMbFor` as "no override" — a choice that silently did nothing. And the
    // ceiling applies here as much as to the app-wide field, since it bounds memory.
    if (upload === null || upload < 1 || upload > MAX_UPLOAD_MB_CEILING) {
      ctx.addIssue({
        code: "custom",
        path: ["limits", UPLOAD_ACTIVITY],
        message: `An upload override must be between 1 and ${MAX_UPLOAD_MB_CEILING} MB, or left unset to use the app-wide figure.`,
      })
    }
  })

export type UserLimitsInput = z.infer<typeof userLimitsSchema>
