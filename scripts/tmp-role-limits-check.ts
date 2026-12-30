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
import { getUserSettings, ADMIN_TIER_ID } from "../src/modules/settings/service.js"
import { updateUserSettings } from "../src/modules/settings/update.service.js"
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

const capsBefore = await db.select().from(roleLimits).where(eq(roleLimits.role, "pro"))

await db.delete(roleLimits).where(eq(roleLimits.role, "pro"))

try {
  if (anAdmin) {
    ok("an admin has no limit state", (await limitState(anAdmin.id, "test")) === null)
  }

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

  const inherited = await getUserSettings(TEMP_PRO_ID)
  const [appRow] = await db
    .select()
    .from(appSettings)
    .where(eq(appSettings.userId, ADMIN_TIER_ID))
    .limit(1)
  ok(
    "a pro with no row inherits the app's selection",
    !appRow || inherited.ttsProvider === appRow.ttsProvider,
    `${inherited.ttsProvider} vs ${appRow?.ttsProvider}`,
  )
  ok("the row it reports is the pro's own id", inherited.userId === TEMP_PRO_ID)

  const parsed = updateSettingsSchema.safeParse(inherited)
  ok("the panel's own payload validates", parsed.success, JSON.stringify(parsed.error?.issues?.[0]))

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

  const locks = (proLocked: boolean, userLocked: boolean) => ({ proLocked, userLocked })
  ok("a model open to pro is offered to a pro", offeredTo(locks(false, true), "pro"))
  ok("and not to a user it is locked against", !offeredTo(locks(false, true), "user"))
  ok("a model locked against pro is not offered to a pro", !offeredTo(locks(true, false), "pro"))
  ok("a locked model is still offered to an admin", offeredTo(locks(true, true), "admin"))

  const chatModel = (await getModelsForTask("chatbot")).find(
    (model) => model.value !== appRow?.defaultModel,
  )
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
        (refused as { code?: string } | null)?.code === "MODEL_LOCKED",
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
