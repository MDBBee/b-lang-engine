/**
 * Which model translates a lesson, from the live catalogue and settings.
 *
 * `translation.service.ts` takes `translationModels(userId)[0]` — the Translate model
 * setting when it is in the translation pool, else the pool's first entry. There is no
 * fallback chain: that one model either answers or the batch fails.
 */
import { sql } from "drizzle-orm"
import { db } from "../src/core/database/index.js"
import { getModelsForTask } from "../src/core/llm/catalogue.js"

const genPool = await getModelsForTask("taxi-exam")
console.log(`\ntaxi-exam (generation) pool (${genPool.length}):`)
for (const m of genPool) console.log(`  ${m.value}  thinks=${m.declaredReasoning}`)

const pool = await getModelsForTask("translation")
console.log(`\ntranslation pool — JSON schema, no taxi baseline (${pool.length}):`)
for (const m of pool) {
  console.log(`  ${m.value}  thinks=${m.declaredReasoning}  sortOrder=${m.sortOrder}`)
}
const poolValues = new Set(pool.map((m) => m.value))
console.log(
  pool.length === 0
    ? "\nEMPTY -> streamTutorialTranslation throws NO_MODEL_AVAILABLE (409)"
    : `\nfallback head: ${pool[0]?.value}`,
)

const settings = await db.execute(
  sql`select "userId", "generateModel", "translateModel" from app_settings order by "userId"`,
)
console.log("\nstored Generate model per settings row:")
for (const row of ((settings as any).rows ?? settings) as {
  userId: string
  generateModel: string | null
  translateModel: string | null
}[]) {
  const used = row.translateModel && poolValues.has(row.translateModel)
  console.log(
    `  ${row.userId.padEnd(16)} translateModel=${row.translateModel ?? "(unset)"}` +
      `  -> translates with ${used ? row.translateModel : (pool[0]?.value ?? "NOTHING")}`,
  )
}

const used = await db.execute(
  sql`select model, count(*) as lessons from tutorial_translations group by model order by count(*) desc`,
)
console.log("\nmodels that have actually translated a lesson:")
const rows = ((used as any).rows ?? used) as { model: string; lessons: number }[]
if (rows.length === 0) console.log("  (none stored yet)")
for (const r of rows) console.log(`  ${r.model}  ${r.lessons} lesson(s)`)
process.exit(0)
