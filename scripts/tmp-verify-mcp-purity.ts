/**
 * Proves the MCP server's import chain never evaluates the database module.
 *
 * Run with the cwd set outside the engine and DATABASE_URL unset: dotenv then finds
 * no .env, so if these imports reach core/config.ts its Zod parse throws.
 *
 * The last check is what makes the rest meaningful rather than vacuous: `runners.ts`
 * (the in-app tool door) imports the database on purpose and MUST throw here. If it
 * ever stops throwing, this script is no longer proving anything.
 */
import { generatedTaxiExamQuestionSchema, taxiExamSectionIdSchema } from "../src/modules/taxi-exam/validators/index.js"
import { DEFAULT_TAXI_EXAM_MODEL } from "../src/core/llm/models.js"
import { TAXI_BANK_TOOLS } from "../src/core/tools/registry.js"
import { toolDeclarations } from "../src/core/tools/chat-tools.js"

console.log("cwd:", process.cwd())
console.log("DATABASE_URL set:", process.env.DATABASE_URL !== undefined)
console.log("ok  validators:", typeof generatedTaxiExamQuestionSchema, typeof taxiExamSectionIdSchema)
console.log("ok  models.ts:", DEFAULT_TAXI_EXAM_MODEL)
console.log("ok  registry.ts:", TAXI_BANK_TOOLS.length, "tools")
console.log("ok  chat-tools.ts:", toolDeclarations(TAXI_BANK_TOOLS).length, "declarations")

let runnersThrew = false
try {
  await import("../src/core/tools/runners.js")
} catch (error) {
  runnersThrew = true
  const message = error instanceof Error ? error.message : String(error)
  console.log("ok  runners.ts threw as expected:", message.split("\n")[0].slice(0, 80))
}

if (!runnersThrew) {
  console.error("\nFAIL: runners.ts imported with no DATABASE_URL — this check proves nothing now")
  process.exit(1)
}

console.log("\nPASS: the MCP import chain stayed free of the database")
