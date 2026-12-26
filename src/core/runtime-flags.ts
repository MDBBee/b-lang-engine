import { eq } from "drizzle-orm"
import { db } from "./database/index.js"
import { appSettings } from "./database/schema.js"
import { testingControlsAvailable, env } from "./config.js"
import { forgetSettingsRows } from "./settings-cache.js"
import { LOCAL_TTS_PROVIDER } from "./llm/models.js"

export const ADMIN_TIER_ROW_ID = "__admin_tier__"

export type RuntimeFlags = {
  rateLimitEnabled: boolean
  authBypassEnabled: boolean
}

export const SAFE_DEFAULTS: RuntimeFlags = {
  rateLimitEnabled: true,
  authBypassEnabled: false,
}

const TTL_MS = 5_000

let cached: RuntimeFlags = SAFE_DEFAULTS
let readAt = 0

export async function runtimeFlags(): Promise<RuntimeFlags> {
  if (Date.now() - readAt < TTL_MS) return cached

  try {
    const [row] = await db
      .select({
        rateLimitEnabled: appSettings.rateLimitEnabled,
        authBypassEnabled: appSettings.authBypassEnabled,
      })
      .from(appSettings)
      .where(eq(appSettings.userId, ADMIN_TIER_ROW_ID))
      .limit(1)

    cached = {
      rateLimitEnabled:
        !testingControlsAvailable || (row?.rateLimitEnabled ?? SAFE_DEFAULTS.rateLimitEnabled),
      authBypassEnabled: testingControlsAvailable && (row?.authBypassEnabled ?? false),
    }
    readAt = Date.now()
  } catch (error) {
    console.error("[runtime-flags] could not read the flags, keeping the current values:", error)
  }

  return cached
}

export type RuntimeFlagsUpdate = Partial<RuntimeFlags>

export async function setRuntimeFlags(update: RuntimeFlagsUpdate): Promise<RuntimeFlags> {
  const patch: Record<string, unknown> = { updatedAt: new Date() }
  if (update.rateLimitEnabled !== undefined) patch.rateLimitEnabled = update.rateLimitEnabled
  if (update.authBypassEnabled !== undefined) patch.authBypassEnabled = update.authBypassEnabled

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
      rateLimitEnabled: update.rateLimitEnabled ?? SAFE_DEFAULTS.rateLimitEnabled,
      authBypassEnabled: update.authBypassEnabled ?? SAFE_DEFAULTS.authBypassEnabled,
    })
  }

  readAt = 0
  forgetSettingsRows()
  return runtimeFlags()
}

export type RuntimeFlagsView = RuntimeFlags & {
  testingAvailable: boolean
  testingReason: string
  rateLimitPerMinute: number
}

function missingReason(): string {
  const missing: string[] = []
  if (env.NODE_ENV !== "test") missing.push(`NODE_ENV=test (this engine has ${env.NODE_ENV})`)
  if (!env.TEST_USER_EMAIL) missing.push("TEST_USER_EMAIL set to the account test requests act as")
  return `Unavailable: these switches need ${missing.join(" and ")}. Restart the engine with that set.`
}

export async function runtimeFlagsView(): Promise<RuntimeFlagsView> {
  const flags = await runtimeFlags()
  return {
    ...flags,
    testingAvailable: testingControlsAvailable,
    testingReason: testingControlsAvailable
      ? "Available: this engine was started with NODE_ENV=test and TEST_USER_EMAIL set."
      : env.NODE_ENV === "production"
        ? "Unavailable in production. These protections cannot be switched off on a production engine."
        : missingReason(),
    rateLimitPerMinute: env.RATE_LIMIT_PER_MINUTE,
  }
}
