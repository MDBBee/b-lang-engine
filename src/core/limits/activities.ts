export const LIMIT_ACTIVITIES = [
  "lecture",
  "test",
  "taxi-exam",
  "yki-exam",
  "yki-grading",
  "chat",
  "review",
  "upload",
] as const

export type LimitActivity = (typeof LIMIT_ACTIVITIES)[number]

export const LIMIT_WINDOWS = ["hour", "day", "week", "month"] as const

export type LimitWindow = (typeof LIMIT_WINDOWS)[number]

export const ACTIVITY_LABELS: Record<LimitActivity, string> = {
  lecture: "Lesson generations",
  test: "Test generations",
  "taxi-exam": "Taxi exams started",
  "yki-exam": "YKI exams started",
  "yki-grading": "YKI AI gradings",
  chat: "Chat messages",
  review: "Answer reviews",
  upload: "File uploads",
}

export const WINDOW_LABELS: Record<LimitWindow, string> = {
  hour: "per hour",
  day: "per day",
  week: "per week",
  month: "per month",
}

export const DEFAULT_WINDOW: LimitWindow = "day"

export const WINDOW_MS: Record<LimitWindow, number> = {
  hour: 60 * 60 * 1000,
  day: 24 * 60 * 60 * 1000,
  week: 7 * 24 * 60 * 60 * 1000,
  month: 30 * 24 * 60 * 60 * 1000,
}

export const UPLOAD_ACTIVITY = "upload-mb" as const

export const USER_LIMIT_ACTIVITIES = [...LIMIT_ACTIVITIES, UPLOAD_ACTIVITY] as const

export const DEFAULT_MAX_UPLOAD_MB = 50

export const MAX_UPLOAD_MB_CEILING = 200

export const DEFAULT_MAX_RECORDING_SECONDS = 120

export const MAX_RECORDING_SECONDS_CEILING = 180

export const MB = 1024 * 1024
