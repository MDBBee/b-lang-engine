/** Which catalogue models are eligible for taxi-exam generation right now. */
import { getModelsForTask } from "../src/core/llm/catalogue.js"
const models = await getModelsForTask("taxi-exam")
for (const m of models) console.log(`${m.value}\t${m.label}`)
if (models.length === 0) console.log("NONE eligible for taxi-exam")
process.exit(0)
