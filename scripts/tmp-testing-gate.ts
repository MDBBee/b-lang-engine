/**
 * Prints the engine's view of the two testing switches, for the current environment.
 *
 * Deliberately not a server boot: `server.ts` would run `recoverInterruptedJobs()`, which
 * marks every queued or running job in the shared database as failed — including the live
 * dev engine's.
 */
import { testingControlsAvailable } from "../src/core/config.js"
import { runtimeFlagsView } from "../src/core/runtime-flags.js"

const view = await runtimeFlagsView()
console.log(
  JSON.stringify({ NODE_ENV: process.env.NODE_ENV, testingControlsAvailable, ...view }, null, 2),
)
process.exit(0)
