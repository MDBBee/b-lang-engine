import {
  findModel,
  forgetModelCatalogue,
  getModelList,
  listModels,
} from "../src/core/llm/catalogue.js"
import { cachedSettingsRow, forgetSettingsRows } from "../src/core/settings-cache.js"
import { ADMIN_TIER_ID, getUserSettings } from "../src/modules/settings/service.js"
import { db } from "../src/core/database/index.js"
import { user } from "../src/core/database/schema.js"

let failures = 0

function check(label: string, ok: boolean, detail: string) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label} — ${detail}`)
  if (!ok) failures += 1
}

console.log("\n--- llm_models catalogue ---")

const first = await listModels()
const second = await listModels()
check("second read is cached", first === second, `${first.length} models, same array reference`)

forgetModelCatalogue()
const third = await listModels()
check(
  "a write clears the cache",
  third !== first && third.length === first.length,
  `re-read returned a new array of ${third.length} models`,
)

const sample = third[0]
const found = await findModel(sample.value)
check(
  "findModel returns the right row",
  found?.value === sample.value && found?.apiKeyEnv === sample.apiKeyEnv,
  `${sample.value} → apiKeyEnv ${found?.apiKeyEnv}`,
)
check(
  "findModel misses cleanly",
  (await findModel("definitely/not-a-model")) === null,
  "an unknown id returns null rather than throwing",
)

forgetModelCatalogue()
const inFlight = listModels()
forgetModelCatalogue()
const stale = await inFlight
check(
  "a write during a read is not cached as fresh",
  (await listModels()) !== stale,
  "the interrupted read returned its rows but did not store them",
)

const chain = await getModelList("tutorial")
check(
  "task lists still resolve",
  chain.length > 0,
  `tutorial chain: ${chain.slice(0, 2).join(", ")}${chain.length > 2 ? ", …" : ""}`,
)

console.log("\n--- app_settings rows ---")

const adminFirst = await cachedSettingsRow(ADMIN_TIER_ID)
const adminSecond = await cachedSettingsRow(ADMIN_TIER_ID)
check(
  "second read is cached",
  adminFirst === adminSecond,
  adminFirst ? "same row object returned" : "no admin row, and the same absence returned",
)

forgetSettingsRows()
const adminThird = await cachedSettingsRow(ADMIN_TIER_ID)
check(
  "a write clears the cache",
  adminFirst === undefined ? adminThird === undefined : adminThird !== adminFirst,
  adminFirst ? "re-read returned a new row object" : "still absent, re-read from the database",
)

const absentKey = "__cache_probe_absent__"
const coldStart = Date.now()
const absent = await cachedSettingsRow(absentKey)
const coldMs = Date.now() - coldStart
const warmStart = Date.now()
for (let i = 0; i < 50; i += 1) await cachedSettingsRow(absentKey)
const warmMs = Date.now() - warmStart
check(
  "absence is cached, not re-queried",
  absent === undefined && warmMs < 50,
  `first read ${coldMs}ms, then 50 reads in ${warmMs}ms`,
)

const [someone] = await db.select({ id: user.id, email: user.email }).from(user).limit(1)
if (someone) {
  const settings = await getUserSettings(someone.id)
  check(
    "getUserSettings still resolves",
    typeof settings.defaultModel === "string" && settings.defaultModel.length > 0,
    `chat model ${settings.defaultModel}, tts ${settings.ttsProvider}`,
  )
} else {
  console.log("SKIP  getUserSettings — no accounts in this database")
}

console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) failed.`)
process.exit(failures === 0 ? 0 : 1)
