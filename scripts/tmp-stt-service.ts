/**
 * What the STT service switch is set to, and whether the weights are actually there.
 *
 * The two reasons the bundled transcriber can be unavailable are a switch in the database
 * and a missing download, and they look identical from the browser — so this prints both
 * beside each other, plus the model paths it checks, which is what tells a wrong
 * `STT_MODEL_DIR` apart from an absent file.
 *
 * Deliberately not a server boot, for the reason `tmp-testing-gate.ts` gives: `server.ts`
 * would run `recoverInterruptedJobs()` and fail the live dev engine's jobs.
 */
import { existsSync } from "node:fs"
import { resolve } from "node:path"
import { env } from "../src/core/config.js"
import { serviceFlags } from "../src/core/services.js"
import { sttInstalled } from "../src/core/stt/orukeet.js"
import { db } from "../src/core/database/index.js"
import { appSettings } from "../src/core/database/schema.js"

const dir = resolve(process.cwd(), env.STT_MODEL_DIR)
const files = ["encoder.int8.onnx", "decoder.int8.onnx", "joiner.int8.onnx", "tokens.txt"]

// Every row's stored pair, because the switch being on proves nothing if a resolved
// `browser` has been written back over somebody's saved `orukeet`.
const rows = await db
  .select({
    userId: appSettings.userId,
    sttProvider: appSettings.sttProvider,
    sttModel: appSettings.sttModel,
  })
  .from(appSettings)

console.log(
  JSON.stringify(
    {
      ...(await serviceFlags()),
      storedChoices: rows,
      sttInstalled: sttInstalled(),
      STT_MODEL_DIR: env.STT_MODEL_DIR,
      resolvedDir: dir,
      files: Object.fromEntries(files.map((name) => [name, existsSync(resolve(dir, name))])),
    },
    null,
    2,
  ),
)
process.exit(0)
