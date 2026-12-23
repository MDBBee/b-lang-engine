/**
 * Puts the transcription models in the catalogue, through the same service the admin
 * panel calls — so sort order, key resolution and the cache clear all happen as they
 * would from the UI.
 *
 *   pnpm tsx scripts/tmp-add-stt-models.ts
 *
 * Safe to re-run: a model already catalogued is reported and skipped. Costs nothing —
 * `probeModel` does not probe a transcription model.
 */
import { createModel } from "../src/modules/llm-models/service.js"

const MODELS = [
  "fish-audio/transcribe-2-pro:free",
  "fish-audio/transcribe-1-pro",
  "fish-audio/transcribe-1",
]

for (const value of MODELS) {
  try {
    const added = await createModel({
      value,
      provider: "openrouter",
      application: "audio-stt",
      apiKeyEnv: "OPENROUTER_API_KEY",
    })
    const standing = added.declaredAt ? "listed by OpenRouter" : "not verified (unlisted)"
    console.log(`added   ${value} — ${standing}`)
  } catch (error) {
    console.log(`skipped ${value} — ${error instanceof Error ? error.message : String(error)}`)
  }
}
