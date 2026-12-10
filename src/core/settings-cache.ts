/**
 * The `app_settings` rows in memory.
 *
 * `getUserSettings` and `getModelPlacement` read a row on every settings page load, every
 * chat, every generation and every synthesis — `ttsVoiceFor` goes through
 * `getUserSettings` — so an uncached read puts a database round trip on the hot path of an
 * app whose whole queue design exists to keep Postgres asleep. This is the same move
 * `runtime-flags.ts` makes for the two testing switches on the admin row, and the same one
 * `llm/catalogue.ts` makes for the model rows.
 *
 * **It lives in `core/` so every writer can reach it.** `app_settings` is written from six
 * files, one of them `core/runtime-flags.ts`, and `core/` must not import a feature module.
 * A cache owned by `modules/settings/service.ts` would therefore be unreachable from the
 * writer most likely to touch the row.
 *
 * **Cleared on write, not waited out.** Every writer calls `forgetSettingsRows()`, so a
 * saved change is visible on the next request. The hour is only a backstop for a write this
 * process never saw — `db:studio`, `db:seed`, a script — and it assumes **one engine
 * instance**, as the rate limiter's `windows` map and the in-process queue already do.
 *
 * **Absence is cached as its own state**, not as "nothing stored yet". Whether the row
 * exists changes what `getModelPlacement` answers: retention and the upload cap can insert
 * the admin row with `defaultModel: ""`, which is not the same as having no row at all. An
 * entry holding `undefined` records "looked, and there is none".
 *
 * **Rows are shared, not copied**, as in `llm/catalogue.ts`. No caller mutates one today —
 * every one reads fields or spreads them — so a caller that wants to edit one must copy it
 * first.
 */
import { eq } from "drizzle-orm"
import { db } from "./database/index.js"
import { appSettings } from "./database/schema.js"

export type AppSettingsRow = typeof appSettings.$inferSelect

const CACHE_MS = 60 * 60 * 1000

/**
 * Keyed by the row's `userId`, which is a tier id or a pro's own user id. It is never
 * evicted by key, so it holds at most one entry per tier plus one per pro account that has
 * saved a setting — a handful, each a single row.
 */
const rows = new Map<string, { row: AppSettingsRow | undefined; at: number }>()

/**
 * Bumped by every clear, so a read that began before a write cannot store its now-stale
 * row afterwards. With an hour-long window that entry would outlive the change it missed,
 * which is the one way a long cache turns a saved setting into a silently ignored one.
 */
let generation = 0

/** Drop every cached row. Call after **any** `app_settings` write. */
export function forgetSettingsRows(): void {
  rows.clear()
  generation += 1
}

/** One `app_settings` row by its `userId`, or `undefined` if there is none. */
export async function cachedSettingsRow(rowId: string): Promise<AppSettingsRow | undefined> {
  const hit = rows.get(rowId)
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.row

  const readAt = generation
  const [row] = await db.select().from(appSettings).where(eq(appSettings.userId, rowId)).limit(1)

  // Stored only on a clean read: a failed query throws, as it did before, and a write that
  // landed mid-query leaves this row unstored rather than cached as fresh.
  if (generation === readAt) rows.set(rowId, { row, at: Date.now() })
  return row
}
