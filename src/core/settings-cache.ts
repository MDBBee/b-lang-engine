import { eq } from "drizzle-orm"
import { db } from "./database/index.js"
import { appSettings } from "./database/schema.js"

export type AppSettingsRow = typeof appSettings.$inferSelect

const CACHE_MS = 60 * 60 * 1000

const rows = new Map<string, { row: AppSettingsRow | undefined; at: number }>()

let generation = 0

export function forgetSettingsRows(): void {
  rows.clear()
  generation += 1
}

export async function cachedSettingsRow(rowId: string): Promise<AppSettingsRow | undefined> {
  const hit = rows.get(rowId)
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.row

  const readAt = generation
  const [row] = await db.select().from(appSettings).where(eq(appSettings.userId, rowId)).limit(1)

  if (generation === readAt) rows.set(rowId, { row, at: Date.now() })
  return row
}
