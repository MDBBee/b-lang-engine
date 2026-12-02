import { createApp } from "./app.js"
import { env } from "./core/config.js"
import { declareUndeclaredModels } from "./core/llm/verify.js"
import { recoverInterruptedJobs } from "./core/jobs/queue.js"

const app = createApp()

app.listen(env.PORT, () => {
  console.log(`b-lang-engine running on http://localhost:${env.PORT} [${env.NODE_ENV}]`)

  // The queue lives in this process, so a restart left any unfinished job stranded with
  // no function to resume. Mark those failed rather than retry them: re-running a
  // generation that was most of the way through would pay the model twice. Not awaited,
  // for the same reason as the model declaration below — the engine must still serve if
  // the database is unreachable.
  recoverInterruptedJobs()
    .then((count) => {
      if (count > 0) console.log(`[jobs] marked ${count} interrupted job(s) from the last run`)
    })
    .catch((error: Error) => {
      console.error(`[jobs] could not reconcile interrupted jobs: ${error.message}`)
    })

  // Ask the provider what the catalogue's never-declared models support, so their
  // capabilities default to the provider's claim instead of the column defaults.
  // Deliberately after listen and not awaited: the engine must start and serve even
  // with no network, and a model stays usable where its claim already fits.
  declareUndeclaredModels()
    .then(({ declared, missing }) => {
      if (declared.length > 0) console.log(`[llm] declared capabilities for ${declared.join(", ")}`)
      if (missing.length > 0) console.error(`[llm] not in OpenRouter's list: ${missing.join(", ")}`)
    })
    .catch((error: Error) => {
      console.error(`[llm] could not read OpenRouter's model list: ${error.message}`)
    })
})
