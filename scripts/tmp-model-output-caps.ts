/**
 * The completion-token ceiling each translation-eligible model actually allows.
 *
 * `MAX_BATCH_TOKENS` is sent verbatim as `max_tokens`, so a model whose own limit is lower
 * could refuse the request outright. Reads OpenRouter's public `/models` and reports the
 * limit beside the cap, for every model `generationModels(..., "taxi-exam")` may pick.
 */
import { eq } from "drizzle-orm"
import { db } from "../src/core/database/index.js"
import { user } from "../src/core/database/schema.js"
import { generationModels } from "../src/modules/settings/service.js"

const [admin] = await db.select({ id: user.id }).from(user).where(eq(user.role, "admin")).limit(1)
const models = await generationModels(admin!.id, "taxi-exam")

const listing = (await (await fetch("https://openrouter.ai/api/v1/models")).json()) as {
  data: {
    id: string
    context_length: number
    top_provider?: { max_completion_tokens: number | null }
  }[]
}
const byId = new Map(listing.data.map((entry) => [entry.id, entry]))

console.log(`eligible models for translation: ${models.length}\n`)
for (const model of models) {
  const entry = byId.get(model)
  const cap = entry?.top_provider?.max_completion_tokens
  console.log(
    `${model}\n  max_completion_tokens: ${cap ?? "not stated"}   context: ${entry?.context_length ?? "?"}`,
  )
}
process.exit(0)
