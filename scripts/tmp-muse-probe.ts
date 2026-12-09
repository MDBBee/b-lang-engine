/**
 * Reproduce `createModel`'s verify half for Muse with no database write.
 *
 * `probeModel` only needs the catalogue row for `apiKeyFor`, which falls back to
 * OPENROUTER_API_KEY for a model that is not in it — so this runs the real probe
 * sequence against the real provider while leaving the catalogue untouched.
 */
import { declareModel, probeModel } from "../src/core/llm/verify.js"

const value = "meta/muse-ember-1.1:free"
try {
  const declared = await declareModel(value)
  console.log("declare OK:", JSON.stringify(declared, null, 2))
  const probe = await probeModel(value, "text-vision", declared)
  console.log("\nprobe verdicts:", JSON.stringify(probe, null, 2))
} catch (error) {
  const e = error as { name?: string; code?: string; status?: number; message?: string }
  console.log("\nTHREW ->", e.name, "| code:", e.code, "| status:", e.status)
  console.log("message:", e.message)
}
process.exit(0)
