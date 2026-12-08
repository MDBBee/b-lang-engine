/**
 * Proves the Pro role end to end against the real database, without booting a second
 * engine: the role limits, the model lock, and a Pro's own model settings.
 *
 * It imports the app's own services, so what it exercises is exactly what a route would.
 *
 * **It is safe to rerun on a live database.** Everything it touches is either its own
 * throwaway account — created here, and removed in the `finally` along with the
 * `app_settings` row that has no foreign key to cascade it — or a real row whose previous
 * value is read first and written back afterwards. It never leaves a cap or a lock that
 * was not already there, and never removes one that was.
 *
 * **Let it finish.** The restore is a `finally`, which a killed process never reaches —
 * piping this to `head` closes the pipe, Node takes `SIGPIPE`, and the `pro` caps are left
 * as the run set them. Measured on 2026-12-08, with a real cap left at 0/hour. Redirect to
 * a file and read that instead.
 */
import { and, eq, sql } from "drizzle-orm"
import { db } from "../src/core/database/index.js"
import { appSettings, llmModels, roleLimits, user } from "../src/core/database/schema.js"
import {
  listRoleLimits,
  setRoleLimit,
  setRoleLimits,
  limitState,
  assertWithinLimit,
  recordUsage,
} from "../src/modules/limits/service.js"
import {
  getUserSettings,
  updateUserSettings,
  getModelPlacement,
  PUBLIC_TIER_ID,
} from "../src/modules/settings/service.js"
import { updateSettingsSchema } from "../src/modules/settings/validation.js"
import { offeredTo, getModelsForTask } from "../src/core/llm/catalogue.js"

function ok(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`)
  if (!pass) process.exitCode = 1
}

const roles = await db
  .select({ role: user.role, c: sql<number>`count(*)` })
  .from(user)
  .groupBy(user.role)
console.log("roles in the database:", roles.map((r) => `${r.role}=${Number(r.c)}`).join(" "))
console.log("caps already set:", JSON.stringify(await listRoleLimits()))

const [anAdmin] = await db.select({ id: user.id }).from(user).where(eq(user.role, "admin")).limit(1)

// A throwaway pro account, so the refusal path is exercised for real without touching
// anybody's own. Its `user_usage` row cascades away with it; `app_settings` does not have
// a foreign key, so that row is deleted by hand below.
const TEMP_PRO_ID = "tmp-role-limit-check-pro"
async function removeTempPro() {
  await db.delete(appSettings).where(eq(appSettings.userId, TEMP_PRO_ID))
  await db.delete(user).where(eq(user.id, TEMP_PRO_ID))
}
await removeTempPro()
await db.insert(user).values({
  id: TEMP_PRO_ID,
  name: "Role limit check",
  email: `${TEMP_PRO_ID}@example.invalid`,
  role: "pro",
})

// Every cap really stored for this role, so the whole row can be put back as it was: the
// row save below writes all three activities at once.
const capsBefore = await db.select().from(roleLimits).where(eq(roleLimits.role, "pro"))

// Cleared before the assertions, which need a known baseline — an admin may well have set
// real caps for this role, and "no cap means no limit" cannot be checked against one.
// Everything above is read-only, so the restore in the `finally` has the whole snapshot.
await db.delete(roleLimits).where(eq(roleLimits.role, "pro"))

try {
  if (anAdmin) {
    ok("an admin has no limit state", (await limitState(anAdmin.id, "test")) === null)
  }

  // ---- the limits ----
  ok("an uncapped activity reports nothing", (await limitState(TEMP_PRO_ID, "lecture")) === null)

  await setRoleLimit({ role: "pro", activity: "test", maxCount: 0, window: "hour" })
  const state = await limitState(TEMP_PRO_ID, "test")
  ok("a cap reads back for a pro", state?.maxCount === 0 && state?.remaining === 0)

  let threw: unknown = null
  try {
    await assertWithinLimit(TEMP_PRO_ID, "test")
  } catch (error) {
    threw = error
  }
  const refusal = threw as { code?: string; status?: number; message?: string } | null
  ok(
    "a pro at the cap is refused 429",
    refusal?.code === "ROLE_LIMIT_REACHED" && refusal?.status === 429,
  )
  ok("the message names the window", /per hour/.test(String(refusal?.message)))

  await setRoleLimit({ role: "pro", activity: "test", maxCount: 2, window: "day" })
  const raised = await limitState(TEMP_PRO_ID, "test")
  ok("raising the cap frees it", raised?.remaining === 2 && raised?.window === "day")
  await assertWithinLimit(TEMP_PRO_ID, "test")

  await recordUsage(TEMP_PRO_ID, "test")
  const afterOne = await limitState(TEMP_PRO_ID, "test")
  ok("one success is counted", afterOne?.used === 1 && afterOne?.remaining === 1)
  await assertWithinLimit(TEMP_PRO_ID, "test")

  await recordUsage(TEMP_PRO_ID, "test")
  const afterTwo = await limitState(TEMP_PRO_ID, "test")
  ok("the second success exhausts it", afterTwo?.used === 2 && afterTwo?.remaining === 0)
  let second: unknown = null
  try {
    await assertWithinLimit(TEMP_PRO_ID, "test")
  } catch (error) {
    second = error
  }
  ok(
    "and the next request is refused",
    (second as { code?: string } | null)?.code === "ROLE_LIMIT_REACHED",
  )
  ok(
    "another activity keeps its own allowance",
    (await limitState(TEMP_PRO_ID, "lecture")) === null,
  )

  // ---- a pro's own model settings ----
  const inherited = await getUserSettings(TEMP_PRO_ID)
  const [publicRow] = await db
    .select()
    .from(appSettings)
    .where(eq(appSettings.userId, PUBLIC_TIER_ID))
    .limit(1)
  ok(
    "a pro with no row inherits the public tier",
    !publicRow || inherited.ttsProvider === publicRow.ttsProvider,
    `${inherited.ttsProvider} vs ${publicRow?.ttsProvider}`,
  )
  ok("the row it reports is the pro's own id", inherited.userId === TEMP_PRO_ID)

  // Exactly what the "Your models" panel posts back: the whole settings object.
  const parsed = updateSettingsSchema.safeParse(inherited)
  ok("the panel's own payload validates", parsed.success, JSON.stringify(parsed.error?.issues?.[0]))

  // A partial save, as the tutor chat panel sends: the unsent fields must not reset.
  await updateUserSettings(TEMP_PRO_ID, {
    defaultProvider: inherited.defaultProvider,
    defaultModel: inherited.defaultModel,
  })
  const saved = await getUserSettings(TEMP_PRO_ID)
  const [ownRow] = await db
    .select()
    .from(appSettings)
    .where(eq(appSettings.userId, TEMP_PRO_ID))
    .limit(1)
  ok("the save made a row of the pro's own", Boolean(ownRow))
  ok(
    "a partial save keeps the voice it inherited",
    saved.ttsProvider === inherited.ttsProvider && saved.ttsModel === inherited.ttsModel,
    `${saved.ttsProvider}/${saved.ttsModel} vs ${inherited.ttsProvider}/${inherited.ttsModel}`,
  )
  ok("and keeps the generate model", saved.generateModel === inherited.generateModel)

  // ---- the row save: three caps, one window, one request ----
  const row = await setRoleLimits({
    role: "pro",
    window: "week",
    limits: { lecture: 4, test: 9, "taxi-exam": null },
  })
  const proRow = row.filter((limit) => limit.role === "pro")
  ok(
    "a row save writes every cap it was given",
    proRow.length === 2 &&
      proRow.every((limit) => limit.window === "week") &&
      proRow.find((l) => l.activity === "lecture")?.maxCount === 4 &&
      proRow.find((l) => l.activity === "test")?.maxCount === 9,
    JSON.stringify(proRow),
  )
  ok(
    "and a null in the row clears that one",
    !proRow.some((limit) => limit.activity === "taxi-exam"),
  )
  const lectureState = await limitState(TEMP_PRO_ID, "lecture")
  ok(
    "the row's window is in force",
    lectureState?.window === "week" && lectureState?.maxCount === 4,
  )
  ok("the cleared one is unlimited again", (await limitState(TEMP_PRO_ID, "taxi-exam")) === null)

  // A pro may neither read nor write an admin's placement.
  const asPro = await getModelPlacement("pro")
  ok("a pro is not sent the admin tier", asPro.admin === null)
  ok("a pro is still sent the public tier", asPro.public !== null)
  const asUser = await getModelPlacement("user")
  ok("a plain user still sees the public tier", asUser.admin !== null && asUser.public !== null)
  const asAdmin = await getModelPlacement("admin")
  ok("an admin sees both tiers", asAdmin.admin !== null && asAdmin.public !== null)

  // ---- the lock ----
  ok("an open model is offered to a pro", offeredTo({ proLocked: false }, "pro"))
  ok("a locked model is not offered to a pro", !offeredTo({ proLocked: true }, "pro"))
  ok("a locked model is still offered to an admin", offeredTo({ proLocked: true }, "admin"))
  ok("a locked model leaves a plain user's tier alone", offeredTo({ proLocked: true }, "user"))

  const [chatModel] = await getModelsForTask("chatbot")
  if (!chatModel) {
    console.log("SKIP  no chat model in the catalogue, so the live lock was not exercised")
  } else {
    const lockedBefore = chatModel.proLocked
    try {
      await db.update(llmModels).set({ proLocked: true }).where(eq(llmModels.id, chatModel.id))
      let refused: unknown = null
      try {
        await updateUserSettings(TEMP_PRO_ID, {
          defaultProvider: "openrouter",
          defaultModel: chatModel.value,
        })
      } catch (error) {
        refused = error
      }
      ok(
        "a pro cannot save a locked model",
        (refused as { code?: string } | null)?.code === "UNSUPPORTED_MODEL",
        String((refused as { code?: string } | null)?.code),
      )
    } finally {
      await db
        .update(llmModels)
        .set({ proLocked: lockedBefore })
        .where(eq(llmModels.id, chatModel.id))
      const [restored] = await db
        .select({ proLocked: llmModels.proLocked })
        .from(llmModels)
        .where(eq(llmModels.id, chatModel.id))
        .limit(1)
      ok("the model's lock is put back as it was", restored?.proLocked === lockedBefore)
    }
  }
} finally {
  // Put this role's caps back exactly as they were found: clear every activity this run
  // may have written, then restore whatever was really there.
  for (const activity of ["lecture", "test", "taxi-exam"] as const) {
    await setRoleLimit({ role: "pro", activity, maxCount: null, window: "hour" })
  }
  for (const cap of capsBefore) {
    await setRoleLimit({
      role: "pro",
      activity: cap.activity as "lecture" | "test" | "taxi-exam",
      maxCount: cap.maxCount,
      window: cap.window as "hour" | "day" | "week" | "month",
    })
  }
  const capsAfter = await db.select().from(roleLimits).where(eq(roleLimits.role, "pro"))
  ok(
    "this role's caps are as they were before the run",
    capsAfter.length === capsBefore.length &&
      capsBefore.every((before) =>
        capsAfter.some(
          (after) =>
            after.activity === before.activity &&
            after.maxCount === before.maxCount &&
            after.window === before.window,
        ),
      ),
    `${capsBefore.length} before, ${capsAfter.length} after`,
  )

  await removeTempPro()
  const [left] = await db
    .select({ id: user.id })
    .from(user)
    .where(eq(user.id, TEMP_PRO_ID))
    .limit(1)
  const [leftSettings] = await db
    .select({ id: appSettings.id })
    .from(appSettings)
    .where(eq(appSettings.userId, TEMP_PRO_ID))
    .limit(1)
  ok("the throwaway account and its settings are gone", !left && !leftSettings)
}

process.exit(process.exitCode ?? 0)
