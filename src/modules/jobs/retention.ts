/**
 * How long a finished job's row is kept, and the cleanup that enforces it.
 *
 * Nothing used to remove a `jobs` row, so the table only ever grew — a generated test
 * warms its audio, which is a row, so the rate is set by use rather than by anything an
 * admin does. This is the one knob: finished rows older than N days go.
 *
 * **No scheduler.** The queue's whole premise is that an idle app does no work, because a
 * serverless Postgres bills for staying awake; a `setInterval` sweeping a table every hour
 * would undo that on its own. Cleanup runs at boot, at most once a day behind a new job,
 * and immediately when an admin changes the number.
 */
import { eq } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { appSettings } from "../../core/database/schema.js"
import { forgetSettingsRows } from "../../core/settings-cache.js"
import { logDevelopmentEvent } from "../../core/logging.js"
import { LOCAL_TTS_PROVIDER } from "../../core/llm/models.js"
import { ADMIN_TIER_ID } from "../settings/service.js"
import { deleteJobsOlderThan } from "./service.js"

/** Long enough to look into last week's failure, short enough that nothing piles up. */
export const DEFAULT_JOB_RETENTION_DAYS = 5

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * The setting lives on the admin tier row.
 *
 * `app_settings` is keyed by tier, not by person, and this is app-wide rather than tiered —
 * so it is kept on the admin row, the only one an admin edits, and read from there for
 * everybody. A missing row or a null means the default.
 */
export async function getJobRetentionDays(): Promise<number> {
  const [row] = await db
    .select({ days: appSettings.jobRetentionDays })
    .from(appSettings)
    .where(eq(appSettings.userId, ADMIN_TIER_ID))
    .limit(1)

  return row?.days ?? DEFAULT_JOB_RETENTION_DAYS
}

/**
 * Saves the number of days, then applies it at once.
 *
 * Written as an update, with an insert only when the admin row is genuinely absent:
 * `defaultModel` is `notNull()` with no column default, so a bare upsert of this one field
 * would fail on a fresh database. A row that does not exist yet gets the same empty-string
 * placeholder the settings service resolves from the catalogue on read.
 */
export async function setJobRetentionDays(
  days: number,
): Promise<{ days: number; removed: number }> {
  const updated = await db
    .update(appSettings)
    .set({ jobRetentionDays: days, updatedAt: new Date() })
    .where(eq(appSettings.userId, ADMIN_TIER_ID))
    .returning({ id: appSettings.id })

  if (updated.length === 0) {
    await db.insert(appSettings).values({
      userId: ADMIN_TIER_ID,
      defaultModel: "",
      // Stated, not left to the column default, which is `openrouter` — while a *missing*
      // row reads as the local provider. Without this, saving a retention window on a
      // fresh database would be the write that silently moved the admin tier onto a
      // billed cloud voice. Every other default already matches its read fallback.
      ttsProvider: LOCAL_TTS_PROVIDER,
      jobRetentionDays: days,
    })
  }
  forgetSettingsRows()

  // Applied now rather than at the next boot, so the admin sees the number they just chose
  // take effect on the list they are looking at.
  const removed = await deleteJobsOlderThan(new Date(Date.now() - days * DAY_MS))
  return { days, removed }
}

/** Removes finished jobs older than the configured window. Returns how many went. */
export async function runRetentionCleanup(): Promise<number> {
  const days = await getJobRetentionDays()
  return deleteJobsOlderThan(new Date(Date.now() - days * DAY_MS))
}

let lastSweep = 0

/**
 * Cleanup behind a newly queued job, at most once a day.
 *
 * Without this a server left up for a fortnight would never sweep, since the only other
 * trigger is a restart. Throttled in memory and not awaited: the caller is enqueueing work
 * and must not wait on a delete, and a failure here is a tidying matter, not the job's.
 */
export function sweepRetentionOccasionally(): void {
  if (Date.now() - lastSweep < DAY_MS) return
  lastSweep = Date.now()

  void runRetentionCleanup().catch((error: unknown) => {
    logDevelopmentEvent("job.retention_failed", {
      error: error instanceof Error ? error.message : String(error),
    })
  })
}
