/** What TTS models are in the catalogue now, and what each declares. Select-only. */
import { getModelsForApplication } from "../src/core/llm/catalogue.js"

for (const model of await getModelsForApplication("audio-tts")) {
  console.log(`${model.value}`)
  console.log(`  label=${model.label}  vendor=${model.vendor}  probedTts=${model.probedTts}`)
  console.log(`  declaredTtsParams=${JSON.stringify(model.declaredTtsParams)}`)
}
process.exit(0)
