/**
 * Prove `declaredReasoning` is filled for every catalogue model.
 *
 * The column is nullable and was added after every existing row was declared, so
 * `declareUndeclaredModels`' ordinary "declaredAt IS NULL" rule would never reach it.
 * Run this after a boot (or on its own) to see the real values rather than assume.
 */
import { db } from "../src/core/database/index.js"
import { llmModels } from "../src/core/database/schema.js"
import { declareUndeclaredModels } from "../src/core/llm/verify.js"
import { sql } from "drizzle-orm"

const show = async (when: string) => {
  const rows = await db
    .select({
      value: llmModels.value,
      app: llmModels.application,
      reasoning: llmModels.declaredReasoning,
    })
    .from(llmModels)
    .orderBy(llmModels.value)
  const nulls = rows.filter((r) => r.reasoning === null).length
  console.log(`\n${when}: ${rows.length} models, ${nulls} still null`)
  for (const r of rows) {
    const mark = r.reasoning === null ? "?" : r.reasoning ? "THINKS" : "no"
    console.log(`  ${mark.padEnd(7)} ${r.value}  (${r.app})`)
  }
}

// Clear it first, so the real code path recomputes every row rather than skipping the
// ones already filled. Safe to do: this column is derived from a free GET and nothing but
// the models dialog reads it.
await db.execute(sql`update llm_models set "declaredReasoning" = null`)
await show("before")
const result = await declareUndeclaredModels()
console.log("\ndeclareUndeclaredModels ->", result)
await show("after")
process.exit(0)
