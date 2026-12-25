/** Does what getUserSettings returns survive the schema the view posts it back through? */
import { getUserSettings } from "../src/modules/settings/service.js"
import { updateSettingsSchema } from "../src/modules/settings/validation.js"

const settings = await getUserSettings("__admin_tier__")
const one = updateSettingsSchema.safeParse(settings)
console.log("\nuser settings schema:", one.success ? "PARSES" : "REJECTED")
if (!one.success)
  for (const i of one.error.issues) console.log(`   ${i.path.join(".")}: ${i.message}`)
process.exit(0)
