import { createApp } from "./app.js"
import { env } from "./core/config.js"
import { declareUndeclaredModels } from "./core/llm/verify.js"
import { onJobEnqueued, recoverInterruptedJobs } from "./core/jobs/queue.js"
import { runRetentionCleanup, sweepRetentionOccasionally } from "./modules/jobs/retention.js"

const app = createApp()

// Finished job rows are swept by age, and this is where the sweeping is arranged: once at
// boot below, and at most once a day behind a newly queued job. No timer, so an idle app
// still does no work at all — the reason this queue has no broker in the first place.
onJobEnqueued(sweepRetentionOccasionally)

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

  // Races the reconcile above, harmlessly: cleanup only ever removes finished rows, so a
  // job still marked `running` from the last process is skipped whichever lands first, and
  // is swept a restart later once the reconcile has failed it. Not awaited, like the rest.
  runRetentionCleanup()
    .then((removed) => {
      if (removed > 0) console.log(`[jobs] removed ${removed} job row(s) past their retention`)
    })
    .catch((error: Error) => {
      console.error(`[jobs] could not apply job retention: ${error.message}`)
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
