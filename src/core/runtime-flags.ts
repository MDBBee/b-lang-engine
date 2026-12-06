/**
 * The two operational switches an admin can throw: rate limiting, and authentication.
 *
 * They exist for testing. A test run wants to drive thousands of requests from one
 * identity without being throttled, and often without holding a session at all — both of
 * which the app is otherwise right to refuse.
 *
 * **Cached in memory, deliberately.** Every request consults these, so reading the row
 * each time would add a database round trip to the hot path of an app whose whole queue
 * design exists to keep Postgres asleep — and the reads would be heaviest during exactly
 * the test they are meant to enable. The cache is refreshed on write and otherwise
 * expires after `TTL_MS`, so a second engine instance picks a change up within a few
 * seconds rather than never.
 *
 * **Defaults are the safe ones.** A missing row, a null column, or a failed read all mean
 * rate limiting on and the bypass off. The failure case matters most: a database blip must
 * not be a way to turn protections off.
 */
import { eq } from "drizzle-orm"
import { db } from "./database/index.js"
import { appSettings } from "./database/schema.js"
import { testingControlsAvailable, env } from "./config.js"
import { LOCAL_TTS_PROVIDER } from "./llm/models.js"

/** Must match `modules/settings/service.ts#ADMIN_TIER_ID`, which cannot be imported here
 * without `core` depending on a feature module. Asserted by a test. */
export const ADMIN_TIER_ROW_ID = "__admin_tier__"

export type RuntimeFlags = {
  /**
   * False only while an admin has switched throttling off for a test.
   *
   * Always true unless `testingControlsAvailable` — the environment gate — is also true,
   * so the stored value is a preference within a permission, never the permission itself.
   */
  rateLimitEnabled: boolean
  /**
   * Whether requests may skip authentication right now.
   *
   * Always false unless `testingControlsAvailable` is also true, on the same reasoning.
   */
  authBypassEnabled: boolean
}

export const SAFE_DEFAULTS: RuntimeFlags = {
  rateLimitEnabled: true,
  authBypassEnabled: false,
}

const TTL_MS = 5_000

let cached: RuntimeFlags = SAFE_DEFAULTS
let readAt = 0

/** The flags as stored, with the environment gate already applied to the bypass. */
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

    // The environment gate is applied here, on the read, not only where the flags are
    // written — so a value stored during an earlier test run cannot keep a protection off
    // on an engine that is no longer a test one. The database holds a preference; this
    // line decides whether it counts.
    cached = {
      rateLimitEnabled:
        !testingControlsAvailable ||
        (row?.rateLimitEnabled ?? SAFE_DEFAULTS.rateLimitEnabled),
      authBypassEnabled: testingControlsAvailable && (row?.authBypassEnabled ?? false),
    }
    readAt = Date.now()
  } catch (error) {
    // Left at whatever was last known good — or the safe defaults on a cold start — and
    // not cached, so the next request tries again. A database failure must never be a
    // route to switching a protection off.
    console.error("[runtime-flags] could not read the flags, keeping the current values:", error)
  }

  return cached
}

/**
 * The synchronous view, for code that cannot await.
 *
 * Only ever the cached value, which `runtimeFlags()` keeps fresh from the request path.
 */
export function runtimeFlagsNow(): RuntimeFlags {
  return cached
}

export type RuntimeFlagsUpdate = Partial<RuntimeFlags>

/**
 * Saves either flag and refreshes the cache at once, so the admin's next request already
 * sees the change rather than waiting out the TTL.
 *
 * Written as an update with an insert only when the admin row is genuinely absent, for
 * the reason `jobs/retention.ts#setJobRetentionDays` documents: `defaultModel` is
 * `notNull()` with no column default, so a bare upsert of one field fails on a fresh
 * database, and `ttsProvider` has to be stated or the insert quietly moves the admin tier
 * onto a billed cloud voice.
 */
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
  return runtimeFlags()
}

/** What the Settings panel needs to draw itself honestly. */
export type RuntimeFlagsView = RuntimeFlags & {
  /**
   * Whether **either** toggle may be used at all on this deployment. False unless this
   * engine was started with `NODE_ENV=test` and `TEST_USER_EMAIL` set, which is why the
   * panel shows both controls disabled with a reason rather than offering switches that
   * would do nothing.
   */
  testingAvailable: boolean
  /** Said plainly, so the panel need not restate the engine's policy. */
  testingReason: string
  /** The ceiling in force when rate limiting is on, so the panel can name the number. */
  rateLimitPerMinute: number
}

/** Which half of the gate this engine fails, so the panel can say so precisely. */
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
