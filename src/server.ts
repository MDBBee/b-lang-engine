import { createApp } from "./app.js"
import { testingControlsAvailable, env } from "./core/config.js"
import { modelInstalled } from "./core/extract/liteparse.js"
import { whisperInstalled } from "./core/stt/whisper.js"
import { declareUndeclaredModels } from "./core/llm/verify.js"
import { laneSnapshots, onJobEnqueued, recoverInterruptedJobs } from "./core/jobs/queue.js"
import { runRetentionCleanup, sweepRetentionOccasionally } from "./modules/jobs/retention.js"
import { applyLaneLimits, applyStartupTuning } from "./modules/jobs/queue-settings.js"

const app = createApp()

/**
 * A rejected promise nobody awaited must not take the server with it.
 *
 * Node's default since v15 is to exit the process, and this app runs its job queue
 * in-process: an exit mid-flight kills every generation, extraction and synthesis along
 * with the API. The queue deliberately starts work without awaiting it (`queue.ts`), and
 * the database it writes to is serverless Postgres that sleeps and reconnects — so a
 * transient rejection is an expected event here, not a programming error to crash on.
 *
 * Logged loudly rather than swallowed: the point is to stay up *and* leave a trace.
 */
process.on("unhandledRejection", (reason) => {
  console.error("[fatal-guard] unhandled rejection:", reason)
})

/**
 * An uncaught *synchronous* throw is different, and is left to exit.
 *
 * It means the process is in a state this code did not plan for, so carrying on would be
 * guessing. Logged first so the reason survives, then rethrown by exiting non-zero, which
 * lets Docker's restart policy do the recovering — `recoverInterruptedJobs()` below is
 * written for exactly that boot.
 */
process.on("uncaughtException", (error) => {
  console.error("[fatal] uncaught exception, exiting:", error)
  process.exit(1)
})

// Finished job rows are swept by age, and this is where the sweeping is arranged: once at
// boot below, and at most once a day behind a newly queued job. No timer, so an idle app
// still does no work at all — the reason this queue has no broker in the first place.
onJobEnqueued(sweepRetentionOccasionally)

app.listen(env.PORT, () => {
  console.log(`b-lang-engine running on http://localhost:${env.PORT} [${env.NODE_ENV}]`)

  // Said at boot, because "can authentication be switched off here?" is a property of how
  // this process was started and is not otherwise visible from anywhere. An operator
  // reading the logs should not have to infer it from a Settings page.
  if (testingControlsAvailable) {
    console.warn(
      "[security] rate limiting and authentication CAN be switched off on this engine (NODE_ENV=test and TEST_USER_EMAIL are both set). Never deploy this to production.",
    )
  }

  // Said at boot for the early notice, but never fatal: refusing to start over an OCR
  // model would take authentication, tests and taxi-exam down with file extraction. The
  // extraction path itself raises OCR_MODEL_MISSING, so an upload fails and says why
  // while the rest of the engine serves. In a container, set LITEPARSE_MODEL_DIR.
  if (!modelInstalled()) {
    console.warn(
      "[extract] the ocria-nano OCR model is not installed, so lecture file extraction will fail. Run `lit models pull ocria-nano`, or set LITEPARSE_MODEL_DIR to the directory containing it.",
    )
  }

  // Only worth saying when an admin has actually selected it: the weights are optional,
  // so their absence is the normal case and a warning on every boot would be noise. The
  // transcribe path raises STT_MODEL_MISSING either way, so dictation fails and says why
  // while the rest of the engine serves - the OCR precedent above.
  if (!whisperInstalled()) {
    console.log(
      "[stt] the local Whisper model is not installed. Speech conversion can still use the browser or OpenRouter; run `pnpm stt:model` to offer the local option.",
    )
  }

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

  // The admin's queue tuning. The three lane limits could be applied at any time, but the
  // parser pool and the Piper voice are each built on first use and then cached, so a
  // stored value only means anything if it is in place before the first upload or the
  // first Play — which is why this runs at boot rather than lazily. Not awaited, like the
  // rest: an unreachable database must not stop the engine serving, and every lane is
  // already running on the environment default until this lands.
  Promise.all([applyLaneLimits(), applyStartupTuning()])
    .then(() => {
      const depths = laneSnapshots()
        .map((lane) => `${lane.lane}=${lane.concurrency}`)
        .join(" ")
      console.log(`[jobs] lane limits ${depths}`)
    })
    .catch((error: Error) => {
      console.error(`[jobs] could not apply queue settings, using defaults: ${error.message}`)
    })

  // Ask the provider what the catalogue's never-declared models support, so their
  // capabilities default to the provider's claim instead of the column defaults.
  // Deliberately after listen and not awaited: the engine must start and serve even
  // with no network, and a model stays usable where its claim already fits.
  declareUndeclaredModels()
    .then(({ declared, missing, filledReasoning }) => {
      if (declared.length > 0) console.log(`[llm] declared capabilities for ${declared.join(", ")}`)
      if (filledReasoning.length > 0)
        console.log(`[llm] read thinking support for ${filledReasoning.join(", ")}`)
      if (missing.length > 0) console.error(`[llm] not in OpenRouter's list: ${missing.join(", ")}`)
    })
    .catch((error: Error) => {
      console.error(`[llm] could not read OpenRouter's model list: ${error.message}`)
    })
})
