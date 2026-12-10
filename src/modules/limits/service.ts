/**
 * Role limits: how much of one activity a role may do in one window.
 *
 * Two deliberate rules shape everything here:
 *
 * - **No row means no limit.** Nothing is capped until an admin sets a cap, so this
 *   feature changes nothing about a running app until it is used.
 * - **An admin is never limited**, and is never charged a usage row either. Caps exist to
 *   bound what a learner may spend of the app's model budget.
 */
import { and, eq, sql } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { appSettings, roleLimits, user, userLimits, userUsage } from "../../core/database/schema.js"
import {
  WINDOW_MS,
  WINDOW_LABELS,
  ACTIVITY_LABELS,
  DEFAULT_MAX_UPLOAD_MB,
  DEFAULT_WINDOW,
  LIMIT_ACTIVITIES,
  MAX_UPLOAD_MB_CEILING,
  UPLOAD_ACTIVITY,
  type LimitActivity,
  type LimitWindow,
} from "../../core/limits/activities.js"
import { ADMIN_TIER_ID } from "../settings/service.js"
import { LOCAL_TTS_PROVIDER } from "../../core/llm/models.js"
import { forgetSettingsRows } from "../../core/settings-cache.js"
import type { RoleLimitInput, RoleLimitsInput, UserLimitsInput } from "./validation.js"

export class LimitError extends Error {
  constructor(
    message: string,
    public code: string,
    public status: number = 400,
  ) {
    super(message)
    this.name = "LimitError"
  }
}

export type RoleLimitRow = {
  role: string
  activity: LimitActivity
  maxCount: number
  window: LimitWindow
}

/** Every cap an admin has set, for the settings panel. */
export async function listRoleLimits(): Promise<RoleLimitRow[]> {
  const rows = await db.select().from(roleLimits)
  return rows.map((row) => ({
    role: row.role,
    activity: row.activity as LimitActivity,
    maxCount: row.maxCount,
    window: row.window as LimitWindow,
  }))
}

/**
 * Save or clear one cap.
 *
 * A null `maxCount` deletes the row, which is how an admin says "unlimited" — storing a
 * very large number instead would leave the panel unable to show the difference between
 * no limit and a generous one.
 */
/** The one write, taking the handle so a row of caps can be saved in one transaction. */
async function writeLimit(
  handle: typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0],
  input: RoleLimitInput,
) {
  if (input.maxCount === null) {
    await handle
      .delete(roleLimits)
      .where(and(eq(roleLimits.role, input.role), eq(roleLimits.activity, input.activity)))
    return
  }

  await handle
    .insert(roleLimits)
    .values({
      role: input.role,
      activity: input.activity,
      maxCount: input.maxCount,
      window: input.window,
    })
    .onConflictDoUpdate({
      target: [roleLimits.role, roleLimits.activity],
      set: { maxCount: input.maxCount, window: input.window, updatedAt: new Date() },
    })
}

export async function setRoleLimit(input: RoleLimitInput): Promise<RoleLimitRow[]> {
  await writeLimit(db, input)
  return listRoleLimits()
}

/**
 * One role's whole row, in one transaction.
 *
 * The panel offers three numbers, one window and one button, so a half-saved row is not a
 * state it can show: either all three caps move or none do.
 */
export async function setRoleLimits(input: RoleLimitsInput): Promise<RoleLimitRow[]> {
  await db.transaction(async (tx) => {
    for (const [activity, maxCount] of Object.entries(input.limits)) {
      await writeLimit(tx, {
        role: input.role,
        activity: activity as LimitActivity,
        maxCount,
        window: input.window,
      })
    }
  })
  return listRoleLimits()
}

async function roleOf(userId: string): Promise<string> {
  const [row] = await db.select({ role: user.role }).from(user).where(eq(user.id, userId)).limit(1)
  return row?.role ?? "user"
}

/**
 * This user's cap for one activity, their own row taking precedence over their role's.
 *
 * Returns `undefined` for "nothing caps this", which covers both an absent role row and a
 * user row that says unlimited — the caller does not have to know which, and both mean
 * the same thing to it.
 */
async function limitFor(
  userId: string,
  role: string,
  activity: LimitActivity,
): Promise<{ maxCount: number; window: string } | undefined> {
  const [own] = await db
    .select()
    .from(userLimits)
    .where(and(eq(userLimits.userId, userId), eq(userLimits.activity, activity)))
    .limit(1)

  // A row with no number is an explicit "unlimited", which is why this is checked for a
  // row rather than for a value: deleting the row would mean "inherit" instead.
  if (own) {
    return own.maxCount === null
      ? undefined
      : { maxCount: own.maxCount, window: own.window ?? "day" }
  }

  const [row] = await db
    .select()
    .from(roleLimits)
    .where(and(eq(roleLimits.role, role), eq(roleLimits.activity, activity)))
    .limit(1)
  return row
}

/**
 * Which pair of columns one activity keeps its counter in.
 *
 * A switch rather than a lookup table of column objects: Drizzle's `set` is typed per
 * column, so a dynamic key would have to be cast — and a cast here would hide exactly the
 * mistake worth catching, writing the lecture count into the test column.
 */
function usageRead(
  row: typeof userUsage.$inferSelect,
  activity: LimitActivity,
): { used: number; since: Date } {
  switch (activity) {
    case "lecture":
      return { used: row.lectureCount, since: row.lectureWindowStart }
    case "test":
      return { used: row.testCount, since: row.testWindowStart }
    case "taxi-exam":
      return { used: row.taxiExamCount, since: row.taxiExamWindowStart }
  }
}

/** The window-start column, so a reset can be made conditional on it not having moved. */
function usageWindowColumn(activity: LimitActivity) {
  switch (activity) {
    case "lecture":
      return userUsage.lectureWindowStart
    case "test":
      return userUsage.testWindowStart
    case "taxi-exam":
      return userUsage.taxiExamWindowStart
  }
}

/** Opens a fresh window: the counter back to zero, and `since` to now. */
function usageReset(activity: LimitActivity, since: Date) {
  switch (activity) {
    case "lecture":
      return { lectureCount: 0, lectureWindowStart: since }
    case "test":
      return { testCount: 0, testWindowStart: since }
    case "taxi-exam":
      return { taxiExamCount: 0, taxiExamWindowStart: since }
  }
}

/**
 * Adds one, in the database rather than in this process.
 *
 * `count + 1` as SQL, not a read-then-write, so two generations finishing at the same
 * instant cannot both read 2 and both store 3. The pre-flight check is still a soft bound
 * — several runs can pass it before any finishes — but the tally itself is now exact.
 */
function usageIncrement(activity: LimitActivity) {
  switch (activity) {
    case "lecture":
      return { lectureCount: sql`${userUsage.lectureCount} + 1` }
    case "test":
      return { testCount: sql`${userUsage.testCount} + 1` }
    case "taxi-exam":
      return { taxiExamCount: sql`${userUsage.taxiExamCount} + 1` }
  }
}

/**
 * This user's usage row, created on first sight.
 *
 * Every non-admin owns one. It is made here rather than at sign-up, so an account that
 * predates this table gets one the moment anything asks — which is when they sign in, as
 * that reads their own limits. `onConflictDoNothing` plus a re-read covers two requests
 * arriving together for a user who has none.
 */
export async function ensureUsageRow(userId: string) {
  const [existing] = await db.select().from(userUsage).where(eq(userUsage.userId, userId)).limit(1)
  if (existing) return existing

  const [created] = await db.insert(userUsage).values({ userId }).onConflictDoNothing().returning()
  if (created) return created

  const [row] = await db.select().from(userUsage).where(eq(userUsage.userId, userId)).limit(1)
  return row!
}

/**
 * What this user has used of one activity in the window currently open.
 *
 * **This is where the reset happens**, and it is lazy on purpose: the first read or write
 * after `WINDOW_MS` has passed zeroes the counter and opens a new window. Nothing sweeps
 * this table on a timer, so an idle app does no work — and because signing in reads the
 * user's own limits, coming back after the window has rolled over is exactly when the
 * count is seen to be fresh.
 */
async function currentUsage(
  userId: string,
  activity: LimitActivity,
  window: LimitWindow,
): Promise<{ used: number; since: Date }> {
  const row = await ensureUsageRow(userId)
  const { used, since } = usageRead(row, activity)
  if (Date.now() - since.getTime() < WINDOW_MS[window]) return { used, since }

  // Conditional on the window not having moved since it was read. Two calls arriving
  // just after a window expires both see the old instant; without this the second one's
  // reset would land *after* the first one's increment and wipe it. The loser's update
  // matches no row, and it then reports the fresh window the winner opened.
  const fresh = new Date()
  const reset = await db
    .update(userUsage)
    .set(usageReset(activity, fresh))
    .where(and(eq(userUsage.userId, userId), eq(usageWindowColumn(activity), since)))
    .returning({ id: userUsage.id })

  if (reset.length > 0) return { used: 0, since: fresh }

  // Somebody else reset it first. Re-read rather than guess: their window instant is the
  // one now stored, and their increment may already be counted.
  const current = usageRead(await ensureUsageRow(userId), activity)
  return { used: current.used, since: current.since }
}

export type LimitState = {
  activity: LimitActivity
  maxCount: number
  window: LimitWindow
  used: number
  remaining: number
  /** ISO instant the window closes and the counter returns to zero. */
  resetsAt: string
}

/**
 * What this user has left of one activity, or null when nothing caps them.
 *
 * Null covers both an admin and an uncapped role, so a caller never has to know which.
 */
export async function limitState(
  userId: string,
  activity: LimitActivity,
): Promise<LimitState | null> {
  const role = await roleOf(userId)
  if (role === "admin") return null

  const limit = await limitFor(userId, role, activity)
  if (!limit) return null

  const window = limit.window as LimitWindow
  const { used, since } = await currentUsage(userId, activity, window)
  return {
    activity,
    maxCount: limit.maxCount,
    window,
    used,
    remaining: Math.max(0, limit.maxCount - used),
    // When the counter next returns to zero, so the panel can say when rather than leave
    // the user to work out what "today" is anchored to.
    resetsAt: new Date(since.getTime() + WINDOW_MS[window]).toISOString(),
  }
}

/**
 * Throws 429 when this user has nothing left of the activity.
 *
 * Call it **before anything is written to the response**: the terminal error handler ends
 * a response whose headers are already sent, which on a streaming route would truncate
 * the stream instead of reporting the refusal.
 */
export async function assertWithinLimit(userId: string, activity: LimitActivity): Promise<void> {
  const state = await limitState(userId, activity)
  if (!state || state.remaining > 0) return

  throw new LimitError(
    `${ACTIVITY_LABELS[state.activity]} are limited to ${state.maxCount} ${WINDOW_LABELS[state.window]} on your account.`,
    "ROLE_LIMIT_REACHED",
    429,
  )
}

/**
 * Adds one to this user's count for the activity.
 *
 * Successes only, so a run that failed on the provider costs nobody their quota. The
 * consequence, accepted knowingly: several runs started at the same moment all pass the
 * pre-flight check before any of them records, so a determined user can exceed a cap by
 * however many they can hold in flight. `rateLimitModelCalls` already bounds that, and
 * reserving up front would mean charging for failures or undoing reservations at boot.
 *
 * **Recorded whether or not a cap exists**, so an admin who sets one later sees a real
 * figure instead of a zero. With no cap there is no window to take, so the counter
 * tumbles on `DEFAULT_WINDOW` and cannot climb for ever.
 *
 * Admins are not recorded and own no row: nothing caps them, and a counter no query reads
 * is noise.
 */
export async function recordUsage(userId: string, activity: LimitActivity): Promise<void> {
  const role = await roleOf(userId)
  if (role === "admin") return

  const limit = await limitFor(userId, role, activity)
  const window = (limit?.window as LimitWindow | undefined) ?? DEFAULT_WINDOW

  // Called for the reset, not for the number: it opens a fresh window if the old one has
  // elapsed, so the increment below lands on 0 rather than on last week's total.
  await currentUsage(userId, activity, window)

  await db.update(userUsage).set(usageIncrement(activity)).where(eq(userUsage.userId, userId))
}

/* ---------------------------------------------------------------- upload size */

/**
 * The largest upload this user may send, in megabytes.
 *
 * Their own override if they have one, otherwise the app-wide figure an admin set,
 * otherwise the default. Unlike the three counted activities **an admin is not exempt**:
 * this bounds the extraction pipeline's memory rather than anyone's model budget, so a
 * file too large to process is too large whoever sent it.
 */
export async function uploadCapMbFor(userId: string): Promise<number> {
  const [own] = await db
    .select({ maxCount: userLimits.maxCount })
    .from(userLimits)
    .where(and(eq(userLimits.userId, userId), eq(userLimits.activity, UPLOAD_ACTIVITY)))
    .limit(1)

  // Null here means "no cap of their own beyond the app's", not "unlimited": the ceiling
  // is a memory bound and `MAX_UPLOAD_MB_CEILING` is the only thing above it.
  if (own?.maxCount != null) return own.maxCount

  return appUploadCapMb()
}

/** The app-wide cap, read from the admin tier row as `jobRetentionDays` is. */
export async function appUploadCapMb(): Promise<number> {
  const [row] = await db
    .select({ mb: appSettings.maxUploadMb })
    .from(appSettings)
    .where(eq(appSettings.userId, ADMIN_TIER_ID))
    .limit(1)
  return row?.mb ?? DEFAULT_MAX_UPLOAD_MB
}

/**
 * Saves the app-wide cap.
 *
 * An update with an insert only when the admin row is genuinely absent, copied from
 * `setJobRetentionDays` for the same reason: `defaultModel` is `notNull()` with no column
 * default, and a bare upsert of this one field would write an empty model and move the
 * admin tier onto a billed cloud voice.
 */
export async function setAppUploadCapMb(mb: number): Promise<number> {
  const updated = await db
    .update(appSettings)
    .set({ maxUploadMb: mb, updatedAt: new Date() })
    .where(eq(appSettings.userId, ADMIN_TIER_ID))
    .returning({ id: appSettings.id })

  if (updated.length === 0) {
    await db.insert(appSettings).values({
      userId: ADMIN_TIER_ID,
      defaultModel: "",
      ttsProvider: LOCAL_TTS_PROVIDER,
      maxUploadMb: mb,
    })
  }
  forgetSettingsRows()
  return mb
}

/** Throws 413 when a declared upload is larger than the caller may send. */
export async function assertUploadWithinCap(userId: string, bytes: number): Promise<void> {
  const capMb = await uploadCapMbFor(userId)
  if (bytes <= capMb * 1024 * 1024) return

  throw new LimitError(
    `That file is larger than the ${capMb} MB upload limit on your account.`,
    "FILE_TOO_LARGE",
    413,
  )
}

/* ------------------------------------------------------- per-user overrides */

export type UserLimitRow = {
  activity: string
  /** Null means "unlimited", which only a stored row can say. */
  maxCount: number | null
  window: LimitWindow | null
}

/** One user's own rows. Absent activities inherit their role, which is the normal case. */
export async function listUserLimits(userId: string): Promise<UserLimitRow[]> {
  const rows = await db.select().from(userLimits).where(eq(userLimits.userId, userId))
  return rows.map((row) => ({
    activity: row.activity,
    maxCount: row.maxCount,
    window: (row.window as LimitWindow | null) ?? null,
  }))
}

/**
 * What an admin needs to edit one person: their role, their role's caps, and their own.
 *
 * The role's caps travel with it so the panel can show "Pro default 10/day" beside an
 * override rather than making an admin open two screens to know what they are replacing.
 */
export async function userLimitsForAdmin(userId: string) {
  const role = await roleOf(userId)
  const roleRows = await listRoleLimits()
  return {
    role,
    roleLimits: roleRows.filter((row) => row.role === role),
    overrides: await listUserLimits(userId),
    appUploadMb: await appUploadCapMb(),
    // Sent so the panel's own field cannot offer a figure the engine would refuse.
    uploadCeilingMb: MAX_UPLOAD_MB_CEILING,
  }
}

/**
 * Replaces one user's overrides with exactly what was sent.
 *
 * `undefined` for an activity means inherit and deletes its row; `null` means unlimited
 * and stores a row with no number. One transaction, so a part-saved person is not a state
 * the panel can show — the same rule `setRoleLimits` follows.
 */
export async function setUserLimits(input: UserLimitsInput): Promise<UserLimitRow[]> {
  await db.transaction(async (tx) => {
    for (const [activity, value] of Object.entries(input.limits)) {
      if (value === undefined) {
        await tx
          .delete(userLimits)
          .where(and(eq(userLimits.userId, input.userId), eq(userLimits.activity, activity)))
        continue
      }

      // No window on the size cap: it is a property of one file, not a rate.
      const window = activity === UPLOAD_ACTIVITY ? null : (input.window ?? "day")
      await tx
        .insert(userLimits)
        .values({ userId: input.userId, activity, maxCount: value, window })
        .onConflictDoUpdate({
          target: [userLimits.userId, userLimits.activity],
          set: { maxCount: value, window, updatedAt: new Date() },
        })
    }
  })
  return listUserLimits(input.userId)
}

/* ------------------------------------------------------------ the user's own */

export type MyLimits = {
  role: string
  /** Only the activities that actually cap this user; an uncapped one is simply absent. */
  limits: LimitState[]
  uploadMb: number
}

/**
 * Everything this user is allowed, for their own settings panel and the low-allowance
 * warning. Open to any signed-in caller: it describes nobody but them.
 */
export async function myLimits(userId: string): Promise<MyLimits> {
  const role = await roleOf(userId)

  // Every non-admin owns a row, including one nothing caps yet: this read is what creates
  // it, and signing in is what performs this read.
  if (role !== "admin") await ensureUsageRow(userId)

  const states = await Promise.all(LIMIT_ACTIVITIES.map((activity) => limitState(userId, activity)))
  return {
    role,
    limits: states.filter((state): state is LimitState => state !== null),
    uploadMb: await uploadCapMbFor(userId),
  }
}
