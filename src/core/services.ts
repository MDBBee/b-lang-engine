import { eq } from "drizzle-orm"
import { db } from "./database/index.js"
import { appSettings } from "./database/schema.js"
import { forgetSettingsRows } from "./settings-cache.js"
import { ADMIN_TIER_ROW_ID } from "./runtime-flags.js"
import { LOCAL_TTS_PROVIDER } from "./llm/models.js"

export const STT_SERVICE_OFF_REASON =
  "Transcribing on this server is switched off. An admin can turn it back on in Settings → Services."

export type ServiceFlags = {
  sttServiceEnabled: boolean
}

export const SERVICE_DEFAULTS: ServiceFlags = { sttServiceEnabled: true }

const TTL_MS = 5_000

let cached: ServiceFlags = SERVICE_DEFAULTS
let readAt = 0

export async function serviceFlags(): Promise<ServiceFlags> {
  if (Date.now() - readAt < TTL_MS) return cached

  try {
    const [row] = await db
      .select({ sttServiceEnabled: appSettings.sttServiceEnabled })
      .from(appSettings)
      .where(eq(appSettings.userId, ADMIN_TIER_ROW_ID))
      .limit(1)

    cached = { sttServiceEnabled: row?.sttServiceEnabled ?? SERVICE_DEFAULTS.sttServiceEnabled }
    readAt = Date.now()
  } catch (error) {
    console.error(
      "[services] could not read the service switches, keeping the current values:",
      error,
    )
  }

  return cached
}

export async function sttServiceEnabled(): Promise<boolean> {
  return (await serviceFlags()).sttServiceEnabled
}

export async function setServiceFlags(update: Partial<ServiceFlags>): Promise<ServiceFlags> {
  const patch: Record<string, unknown> = { updatedAt: new Date() }
  if (update.sttServiceEnabled !== undefined) patch.sttServiceEnabled = update.sttServiceEnabled

  const updated = await db
    .update(appSettings)
    .set(patch)
    .where(eq(appSettings.userId, ADMIN_TIER_ROW_ID))
    .returning({ id: appSettings.id })

  if (updated.length === 0) {
    await db.insert(appSettings).values({
      userId: ADMIN_TIER_ROW_ID,
      defaultModel: "",
      ttsProvider: LOCAL_TTS_PROVIDER,
      sttServiceEnabled: update.sttServiceEnabled ?? SERVICE_DEFAULTS.sttServiceEnabled,
    })
  }

  readAt = 0
  forgetSettingsRows()
  return serviceFlags()
}
