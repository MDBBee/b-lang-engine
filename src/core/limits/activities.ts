/**
 * The activities a role limit can cap, and the windows it can be counted over.
 *
 * In `core/` and free of any database import, so the zod schemas, the middleware and the
 * schema comments all name the same list. A new activity means a new entry here and a
 * `recordUsage` call at the point the work succeeded — nothing else.
 */
export const LIMIT_ACTIVITIES = ["lecture", "test", "taxi-exam"] as const

export type LimitActivity = (typeof LIMIT_ACTIVITIES)[number]

export const LIMIT_WINDOWS = ["hour", "day", "week", "month"] as const

export type LimitWindow = (typeof LIMIT_WINDOWS)[number]

/** What each activity is called in a sentence, as the 429 message reads it. */
export const ACTIVITY_LABELS: Record<LimitActivity, string> = {
  lecture: "Lesson generations",
  test: "Test generations",
  "taxi-exam": "Taxi exams started",
}

export const WINDOW_LABELS: Record<LimitWindow, string> = {
  hour: "per hour",
  day: "per day",
  week: "per week",
  month: "per month",
}

/** How long one allowance lasts, and so when `user_usage` zeroes its counter. */
/**
 * The window a counter is reset on when nothing caps the activity.
 *
 * A non-admin's usage is recorded whether or not a cap exists, so that an admin setting
 * one later sees a real figure rather than a zero. Without a cap there is no window to
 * take, and a counter that never reset would climb for ever — so it tumbles daily, which
 * is also what the admin panel offers by default.
 */
export const DEFAULT_WINDOW: LimitWindow = "day"

export const WINDOW_MS: Record<LimitWindow, number> = {
  hour: 60 * 60 * 1000,
  day: 24 * 60 * 60 * 1000,
  week: 7 * 24 * 60 * 60 * 1000,
  month: 30 * 24 * 60 * 60 * 1000,
}

/**
 * The upload size cap, which is a cap but not a rate.
 *
 * Kept apart from `LIMIT_ACTIVITIES` on purpose: those three are counted over a window
 * and recorded in `generation_usage`, while this one is a property of a single file and
 * is checked against the file's own size. Mixing it into that list would have given the
 * role panel a fourth number sharing a window that means nothing to it.
 */
export const UPLOAD_ACTIVITY = "upload-mb" as const

/** Everything a *per-user* override may name: the three rates, plus the size. */
export const USER_LIMIT_ACTIVITIES = [...LIMIT_ACTIVITIES, UPLOAD_ACTIVITY] as const

export type UserLimitActivity = (typeof USER_LIMIT_ACTIVITIES)[number]

/** What the app accepts when no admin has said otherwise. */
export const DEFAULT_MAX_UPLOAD_MB = 50

/**
 * The most an admin may set the upload cap to, and the zod ceiling on a declared size.
 *
 * `lectures/service.ts#extractFileContent` loads the whole object through
 * `downloadBuffer` and `sharp` makes a second copy of every page it converts, so this is
 * a memory bound rather than a preference: a 500 MB PDF would kill a small instance
 * outright. Raise it only together with that pipeline.
 */
export const MAX_UPLOAD_MB_CEILING = 200

export const MB = 1024 * 1024
