import { eq } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { appSettings } from "../../core/database/schema.js"
import { forgetSettingsRows } from "../../core/settings-cache.js"
import { logDevelopmentEvent } from "../../core/logging.js"
import { LOCAL_TTS_PROVIDER } from "../../core/llm/models.js"
import { ADMIN_TIER_ID } from "../settings/service.js"
import { deleteJobsOlderThan } from "./service.js"

export const DEFAULT_JOB_RETENTION_DAYS = 5

const DAY_MS = 24 * 60 * 60 * 1000

export async function getJobRetentionDays(): Promise<number> {
  const [row] = await db
    .select({ days: appSettings.jobRetentionDays })
    .from(appSettings)
    .where(eq(appSettings.userId, ADMIN_TIER_ID))
    .limit(1)

  return row?.days ?? DEFAULT_JOB_RETENTION_DAYS
}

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
      ttsProvider: LOCAL_TTS_PROVIDER,
      jobRetentionDays: days,
    })
  }
  forgetSettingsRows()

  const removed = await deleteJobsOlderThan(new Date(Date.now() - days * DAY_MS))
  return { days, removed }
}

export async function runRetentionCleanup(): Promise<number> {
  const days = await getJobRetentionDays()
  return deleteJobsOlderThan(new Date(Date.now() - days * DAY_MS))
}

let lastSweep = 0

export function sweepRetentionOccasionally(): void {
  if (Date.now() - lastSweep < DAY_MS) return
  lastSweep = Date.now()

  void runRetentionCleanup().catch((error: unknown) => {
    logDevelopmentEvent("job.retention_failed", {
      error: error instanceof Error ? error.message : String(error),
    })
  })
}
