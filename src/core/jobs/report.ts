export type FailureCause =
  | "restart"
  | "quota"
  | "credits"
  | "output_limit"
  | "rate_limit"
  | "timeout"
  | "network"
  | "model"
  | "setup"
  | "duplicate"
  | "provider"
  | "invalid"
  | "unknown"

const CAUSES: [FailureCause, RegExp][] = [
  ["restart", /^interrupted$/],
  ["quota", /per[- ]day|daily|quota/i],
  ["credits", /\b402\b|insufficient (credits|balance|funds)|more credits|can only afford/i],
  ["output_limit", /length limit|max_tokens|context length|maximum context/i],
  ["rate_limit", /\b429\b|rate.?limit|too many requests/i],
  ["timeout", /timed? ?out/i],
  [
    "network",
    /fetch failed|connection error|ECONN|ENOTFOUND|EAI_AGAIN|^terminated$|socket|network|did not complete/i,
  ],
  ["model", /^404\b|HTTP 404|no endpoints|model is unavailable|model not found/i],
  ["setup", /^40[13]\b|HTTP 40[13]|api[_ ]key|not configured|not installed|unauthori[sz]ed/i],
  ["duplicate", /already exists/i],
  ["provider", /^5\d\d\b|HTTP 5\d\d|provider returned error|overloaded/i],
  ["invalid", /invalid|nothing usable|returned no|no model could/i],
]

export function failureCause(reason: string): FailureCause {
  return CAUSES.find(([, pattern]) => pattern.test(reason))?.[0] ?? "unknown"
}

export type JobFailure = { item: string; reason: string; cause: FailureCause }

export type JobOutcome = "active" | "complete" | "incomplete" | "failed" | "cancelled"

export type JobReport = {
  outcome: JobOutcome
  completed: number | null
  total: number
  missingAudio: number
  model: string | null
  reason: string | null
  cause: FailureCause | null
  failures: JobFailure[]
}

type Result = {
  saved?: number
  savedCount?: number
  questionCount?: number
  recorded?: number
  audioFailed?: number
  cancelled?: boolean
  lastFailure?: string | null
  model?: string | null
  failures?: { item?: string; reason?: string; sectionTitle?: string; message?: string }[]
}

export function jobReport(job: {
  status: string
  total: number
  result: unknown
  error: string | null
}): JobReport {
  const result = (job.result ?? {}) as Result
  const missingAudio = result.audioFailed ?? 0
  const made = result.saved ?? result.savedCount ?? result.recorded ?? result.questionCount
  const completed = made === undefined ? null : made - missingAudio

  const failures = (result.failures ?? []).map((failure) => {
    const reason = failure.reason ?? failure.message ?? ""
    return { item: failure.item ?? failure.sectionTitle ?? "", reason, cause: failureCause(reason) }
  })

  const outcome = outcomeOf(job, result, completed)
  const reason =
    outcome === "failed" || outcome === "incomplete"
      ? (job.error ?? failures[0]?.reason ?? result.lastFailure ?? null)
      : null

  return {
    outcome,
    completed,
    total: job.total,
    missingAudio,
    model: result.model ?? null,
    reason,
    cause: reason ? failureCause(reason) : null,
    failures,
  }
}

function outcomeOf(
  job: { status: string; total: number },
  result: Result,
  completed: number | null,
): JobOutcome {
  if (job.status === "queued" || job.status === "running") return "active"
  if (job.status === "failed") return "failed"
  if (job.status === "cancelled" || result.cancelled) return "cancelled"
  return completed !== null && completed < job.total ? "incomplete" : "complete"
}
