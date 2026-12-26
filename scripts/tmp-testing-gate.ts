import { testingControlsAvailable } from "../src/core/config.js"
import { runtimeFlagsView } from "../src/core/runtime-flags.js"

const view = await runtimeFlagsView()
console.log(
  JSON.stringify({ NODE_ENV: process.env.NODE_ENV, testingControlsAvailable, ...view }, null, 2),
)
process.exit(0)
