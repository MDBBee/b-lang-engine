/** Does what getModelPlacement returns survive the schema the view posts it back through? */
import { getModelPlacement, getUserSettings } from "../src/modules/settings/service.js"
import { updatePlacementSchema, updateSettingsSchema } from "../src/modules/settings/validation.js"

const placement = await getModelPlacement()
console.log("admin tier as sent to the view:", JSON.stringify(placement.admin))

const body = { admin: placement.admin, public: placement.public }
const r = updatePlacementSchema.safeParse(body)
console.log("\nplacement schema:", r.success ? "PARSES" : "REJECTED")
if (!r.success) for (const i of r.error.issues) console.log(`   ${i.path.join(".")}: ${i.message}`)

const settings = await getUserSettings("__admin_tier__")
const one = updateSettingsSchema.safeParse(settings)
console.log("\nuser settings schema:", one.success ? "PARSES" : "REJECTED")
if (!one.success)
  for (const i of one.error.issues) console.log(`   ${i.path.join(".")}: ${i.message}`)
process.exit(0)
