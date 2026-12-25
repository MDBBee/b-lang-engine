/**
 * Which optional services this engine offers, as an admin switch rather than an env var.
 *
 * One today: the bundled Finnish transcriber. It is the only part of the app whose cost is
 * paid simply by being *available* — the weights are a separate ~490 MB download and about
 * 700 MB of resident memory once a single request has touched them, which is a great deal
 * to spend on a fallback most visitors never reach. An env var could already have held
 * that decision, but only by redeploying to change it.
 *
 * **Separate from `runtime-flags.ts` on purpose.** Those two switches are gated on
 * `testingControlsAvailable` and relax a protection; this one is an ordinary operational
 * choice that must work in production, so it shares none of that gating.
 *
 * **Default on, and the failure case follows the default.** Null, a missing row or a failed
 * read all mean available, because that is what every deployment with the weights already
 * had. The asymmetry with the testing flags is deliberate: a database blip must not be able
 * to switch a protection *off* there, and must not withdraw a working feature here.
 */
import { eq } from "drizzle-orm"
import { db } from "./database/index.js"
import { appSettings } from "./database/schema.js"
import { forgetSettingsRows } from "./settings-cache.js"
import { ADMIN_TIER_ROW_ID } from "./runtime-flags.js"
import { LOCAL_TTS_PROVIDER } from "./llm/models.js"

/** What a person is told when they reach for a service an admin has switched off. */
export const STT_SERVICE_OFF_REASON =
  "Transcribing on this server is switched off. An admin can turn it back on in Settings → Services."

export type ServiceFlags = {
  /** Whether `core/stt/orukeet.ts` may load its model and transcribe. */
  sttServiceEnabled: boolean
}

export const SERVICE_DEFAULTS: ServiceFlags = { sttServiceEnabled: true }

const TTL_MS = 5_000

let cached: ServiceFlags = SERVICE_DEFAULTS
let readAt = 0

/**
 * The switches as stored.
 *
 * Cached for the same reason `runtime-flags.ts` is: this is consulted on every dictation
 * and on every settings read, and the app's whole queue design exists to leave Postgres
 * asleep. The TTL is what lets a second instance notice a change at all.
 */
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
    // Left at the last known good value and not cached, so the next caller tries again.
    console.error(
      "[services] could not read the service switches, keeping the current values:",
      error,
    )
  }

  return cached
}

/** Whether the bundled transcriber may run. The one question most callers have. */
export async function sttServiceEnabled(): Promise<boolean> {
  return (await serviceFlags()).sttServiceEnabled
}

/**
 * Saves a switch and refreshes the cache at once, so the admin's next request already sees
 * it rather than waiting out the TTL.
 *
 * An update with an insert only when the admin row is genuinely absent, for the reason
 * `runtime-flags.ts#setRuntimeFlags` documents: `defaultModel` is `notNull()` with no
 * column default, so a bare upsert of one field fails on a fresh database, and
 * `ttsProvider` has to be stated or the insert quietly moves the admin tier onto a billed
 * cloud voice.
 */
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
  // The switch shares its row with the model and voice settings, which are cached whole.
  forgetSettingsRows()
  return serviceFlags()
}
