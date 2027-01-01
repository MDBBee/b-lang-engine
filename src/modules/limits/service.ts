import { and, eq, lt, sql } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { appSettings, roleLimits, user, userLimits, userUsage } from "../../core/database/schema.js"
import {
  WINDOW_MS,
  WINDOW_LABELS,
  ACTIVITY_LABELS,
  DEFAULT_MAX_RECORDING_SECONDS,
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

export async function listRoleLimits(): Promise<RoleLimitRow[]> {
  const rows = await db.select().from(roleLimits)
  return rows.map((row) => ({
    role: row.role,
    activity: row.activity as LimitActivity,
    maxCount: row.maxCount,
    window: row.window as LimitWindow,
  }))
}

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
    case "yki-exam":
      return { used: row.ykiExamCount, since: row.ykiExamWindowStart }
    case "yki-grading":
      return { used: row.ykiGradingCount, since: row.ykiGradingWindowStart }
    case "chat":
      return { used: row.chatCount, since: row.chatWindowStart }
    case "review":
      return { used: row.reviewCount, since: row.reviewWindowStart }
    case "upload":
      return { used: row.uploadCount, since: row.uploadWindowStart }
  }
}

function usageWindowColumn(activity: LimitActivity) {
  switch (activity) {
    case "lecture":
      return userUsage.lectureWindowStart
    case "test":
      return userUsage.testWindowStart
    case "taxi-exam":
      return userUsage.taxiExamWindowStart
    case "yki-exam":
      return userUsage.ykiExamWindowStart
    case "yki-grading":
      return userUsage.ykiGradingWindowStart
    case "chat":
      return userUsage.chatWindowStart
    case "review":
      return userUsage.reviewWindowStart
    case "upload":
      return userUsage.uploadWindowStart
  }
}

function usageReset(activity: LimitActivity, since: Date) {
  switch (activity) {
    case "lecture":
      return { lectureCount: 0, lectureWindowStart: since }
    case "test":
      return { testCount: 0, testWindowStart: since }
    case "taxi-exam":
      return { taxiExamCount: 0, taxiExamWindowStart: since }
    case "yki-exam":
      return { ykiExamCount: 0, ykiExamWindowStart: since }
    case "yki-grading":
      return { ykiGradingCount: 0, ykiGradingWindowStart: since }
    case "chat":
      return { chatCount: 0, chatWindowStart: since }
    case "review":
      return { reviewCount: 0, reviewWindowStart: since }
    case "upload":
      return { uploadCount: 0, uploadWindowStart: since }
  }
}

function usageIncrement(activity: LimitActivity) {
  switch (activity) {
    case "lecture":
      return { lectureCount: sql`${userUsage.lectureCount} + 1` }
    case "test":
      return { testCount: sql`${userUsage.testCount} + 1` }
    case "taxi-exam":
      return { taxiExamCount: sql`${userUsage.taxiExamCount} + 1` }
    case "yki-exam":
      return { ykiExamCount: sql`${userUsage.ykiExamCount} + 1` }
    case "yki-grading":
      return { ykiGradingCount: sql`${userUsage.ykiGradingCount} + 1` }
    case "chat":
      return { chatCount: sql`${userUsage.chatCount} + 1` }
    case "review":
      return { reviewCount: sql`${userUsage.reviewCount} + 1` }
    case "upload":
      return { uploadCount: sql`${userUsage.uploadCount} + 1` }
  }
}

export async function ensureUsageRow(userId: string) {
  const [existing] = await db.select().from(userUsage).where(eq(userUsage.userId, userId)).limit(1)
  if (existing) return existing

  const [created] = await db.insert(userUsage).values({ userId }).onConflictDoNothing().returning()
  if (created) return created

  const [row] = await db.select().from(userUsage).where(eq(userUsage.userId, userId)).limit(1)
  return row!
}

async function currentUsage(
  userId: string,
  activity: LimitActivity,
  window: LimitWindow,
): Promise<{ used: number; since: Date }> {
  const row = await ensureUsageRow(userId)
  const { used, since } = usageRead(row, activity)
  if (Date.now() - since.getTime() < WINDOW_MS[window]) return { used, since }

  const fresh = new Date()
  const reset = await db
    .update(userUsage)
    .set(usageReset(activity, fresh))
    .where(and(eq(userUsage.userId, userId), eq(usageWindowColumn(activity), since)))
    .returning({ id: userUsage.id })

  if (reset.length > 0) return { used: 0, since: fresh }

  const current = usageRead(await ensureUsageRow(userId), activity)
  return { used: current.used, since: current.since }
}

export type LimitState = {
  activity: LimitActivity
  maxCount: number
  window: LimitWindow
  used: number
  remaining: number
  resetsAt: string
}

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
    resetsAt: new Date(since.getTime() + WINDOW_MS[window]).toISOString(),
  }
}

function limitReached(activity: LimitActivity, maxCount: number, window: LimitWindow) {
  return new LimitError(
    `${ACTIVITY_LABELS[activity]} are limited to ${maxCount} ${WINDOW_LABELS[window]} on your account.`,
    "ROLE_LIMIT_REACHED",
    429,
  )
}

export async function assertWithinLimit(userId: string, activity: LimitActivity): Promise<void> {
  const state = await limitState(userId, activity)
  if (!state || state.remaining > 0) return

  throw limitReached(state.activity, state.maxCount, state.window)
}

export async function recordUsage(userId: string, activity: LimitActivity): Promise<void> {
  const role = await roleOf(userId)
  if (role === "admin") return

  const limit = await limitFor(userId, role, activity)
  const window = (limit?.window as LimitWindow | undefined) ?? DEFAULT_WINDOW

  await currentUsage(userId, activity, window)

  await db.update(userUsage).set(usageIncrement(activity)).where(eq(userUsage.userId, userId))
}

export async function spendAllowance(
  userId: string,
  activity: "chat" | "review" | "upload",
): Promise<void> {
  const role = await roleOf(userId)
  if (role === "admin") return

  const limit = await limitFor(userId, role, activity)
  const window = (limit?.window as LimitWindow | undefined) ?? DEFAULT_WINDOW

  await currentUsage(userId, activity, window)

  const spent = await db
    .update(userUsage)
    .set(usageIncrement(activity))
    .where(
      and(
        eq(userUsage.userId, userId),
        limit ? lt(userUsage[`${activity}Count`], limit.maxCount) : undefined,
      ),
    )
    .returning({ id: userUsage.id })

  if (limit && spent.length === 0) throw limitReached(activity, limit.maxCount, window)
}

export async function uploadCapMbFor(userId: string): Promise<number> {
  const [own] = await db
    .select({ maxCount: userLimits.maxCount })
    .from(userLimits)
    .where(and(eq(userLimits.userId, userId), eq(userLimits.activity, UPLOAD_ACTIVITY)))
    .limit(1)

  if (own?.maxCount != null) return own.maxCount

  return appUploadCapMb()
}

export async function appUploadCapMb(): Promise<number> {
  const [row] = await db
    .select({ mb: appSettings.maxUploadMb })
    .from(appSettings)
    .where(eq(appSettings.userId, ADMIN_TIER_ID))
    .limit(1)
  return row?.mb ?? DEFAULT_MAX_UPLOAD_MB
}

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

export async function appMaxRecordingSeconds(): Promise<number> {
  const [row] = await db
    .select({ seconds: appSettings.maxRecordingSeconds })
    .from(appSettings)
    .where(eq(appSettings.userId, ADMIN_TIER_ID))
    .limit(1)
  return row?.seconds ?? DEFAULT_MAX_RECORDING_SECONDS
}

export async function setAppMaxRecordingSeconds(seconds: number): Promise<number> {
  const updated = await db
    .update(appSettings)
    .set({ maxRecordingSeconds: seconds, updatedAt: new Date() })
    .where(eq(appSettings.userId, ADMIN_TIER_ID))
    .returning({ id: appSettings.id })

  if (updated.length === 0) {
    await db.insert(appSettings).values({
      userId: ADMIN_TIER_ID,
      defaultModel: "",
      ttsProvider: LOCAL_TTS_PROVIDER,
      maxRecordingSeconds: seconds,
    })
  }
  forgetSettingsRows()
  return seconds
}

export async function assertUploadWithinCap(userId: string, bytes: number): Promise<void> {
  const capMb = await uploadCapMbFor(userId)
  if (bytes <= capMb * 1024 * 1024) return

  throw new LimitError(
    `That file is larger than the ${capMb} MB upload limit on your account.`,
    "FILE_TOO_LARGE",
    413,
  )
}

export type UserLimitRow = {
  activity: string
  maxCount: number | null
  window: LimitWindow | null
}

export async function listUserLimits(userId: string): Promise<UserLimitRow[]> {
  const rows = await db.select().from(userLimits).where(eq(userLimits.userId, userId))
  return rows.map((row) => ({
    activity: row.activity,
    maxCount: row.maxCount,
    window: (row.window as LimitWindow | null) ?? null,
  }))
}

export async function userLimitsForAdmin(userId: string) {
  const role = await roleOf(userId)
  const roleRows = await listRoleLimits()
  return {
    role,
    roleLimits: roleRows.filter((row) => row.role === role),
    overrides: await listUserLimits(userId),
    appUploadMb: await appUploadCapMb(),
    uploadCeilingMb: MAX_UPLOAD_MB_CEILING,
  }
}

export async function setUserLimits(input: UserLimitsInput): Promise<UserLimitRow[]> {
  await db.transaction(async (tx) => {
    for (const [activity, value] of Object.entries(input.limits)) {
      if (value === undefined) {
        await tx
          .delete(userLimits)
          .where(and(eq(userLimits.userId, input.userId), eq(userLimits.activity, activity)))
        continue
      }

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

export type MyLimits = {
  role: string
  limits: LimitState[]
  uploadMb: number
}

export async function myLimits(userId: string): Promise<MyLimits> {
  const role = await roleOf(userId)

  if (role !== "admin") await ensureUsageRow(userId)

  const states = await Promise.all(LIMIT_ACTIVITIES.map((activity) => limitState(userId, activity)))
  return {
    role,
    limits: states.filter((state): state is LimitState => state !== null),
    uploadMb: await uploadCapMbFor(userId),
  }
}
