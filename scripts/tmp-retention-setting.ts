/**
 * Proves the retention setting round-trips, and restores whatever was there before.
 *
 * The trap this checks: `app_settings.defaultModel` is `notNull()` with no column default,
 * so writing this one field as a bare upsert would throw on a database that has no admin
 * tier row yet. The write is an update-then-insert for that reason.
 *
 * Run: pnpm tsx scripts/tmp-retention-setting.ts
 */
import { eq } from "drizzle-orm"
import { db } from "../src/core/database/index.js"
import { appSettings } from "../src/core/database/schema.js"
import { ADMIN_TIER_ID } from "../src/modules/settings/service.js"
import {
  DEFAULT_JOB_RETENTION_DAYS,
  getJobRetentionDays,
  setJobRetentionDays,
} from "../src/modules/jobs/retention.js"

async function main() {
  const [before] = await db
    .select({ id: appSettings.id, days: appSettings.jobRetentionDays, model: appSettings.defaultModel })
    .from(appSettings)
    .where(eq(appSettings.userId, ADMIN_TIER_ID))
    .limit(1)

  console.log(`\nadmin tier row exists: ${Boolean(before)}`)
  if (before) console.log(`  defaultModel: "${before.model}"`)
  console.log(`  stored days:  ${before?.days ?? "null"}`)

  const fallback = await getJobRetentionDays()
  console.log(`  reads as:     ${fallback} (default ${DEFAULT_JOB_RETENTION_DAYS} when null)`)

  // 9 is not the default, so reading it back proves the write rather than the fallback.
  const saved = await setJobRetentionDays(9)
  const readBack = await getJobRetentionDays()
  console.log(`\nwrote 9 — reported ${saved.days}, swept ${saved.removed}, reads back ${readBack}`)

  // Put it back exactly as found: null if it was null, the old number otherwise.
  await db
    .update(appSettings)
    .set({ jobRetentionDays: before?.days ?? null })
    .where(eq(appSettings.userId, ADMIN_TIER_ID))
  const restored = await getJobRetentionDays()
  console.log(`restored to ${before?.days ?? "null"} — reads as ${restored}`)

  const passed = saved.days === 9 && readBack === 9 && restored === fallback
  console.log(`\n${passed ? "PASS" : "FAIL"}\n`)
  if (!passed) process.exitCode = 1
  process.exit(process.exitCode ?? 0)
}

void main()
