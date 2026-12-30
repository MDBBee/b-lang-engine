import { createApp } from "./app.js"
import { testingControlsAvailable, env } from "./core/config.js"
import { modelInstalled } from "./core/extract/liteparse.js"
import { declareUndeclaredModels } from "./core/llm/declare.js"
import { sttInstalled } from "./core/stt/orukeet.js"
import { laneSnapshots, onJobEnqueued, recoverInterruptedJobs } from "./core/jobs/queue.js"
import { runRetentionCleanup, sweepRetentionOccasionally } from "./modules/jobs/retention.js"
import { failInterruptedExtractions } from "./modules/lectures/extraction.service.js"
import { applyLaneLimits, applyStartupTuning } from "./modules/jobs/queue-settings.js"

const app = createApp()

process.on("unhandledRejection", (reason) => {
  console.error("[fatal-guard] unhandled rejection:", reason)
})

process.on("uncaughtException", (error) => {
  console.error("[fatal] uncaught exception, exiting:", error)
  process.exit(1)
})

onJobEnqueued(sweepRetentionOccasionally)

app.listen(env.PORT, () => {
  console.log(`b-lang-engine running on http://localhost:${env.PORT} [${env.NODE_ENV}]`)

  if (testingControlsAvailable) {
    console.warn(
      "[security] rate limiting and authentication CAN be switched off on this engine (NODE_ENV=test and TEST_USER_EMAIL are both set). Never deploy this to production.",
    )
  }

  if (!modelInstalled()) {
    console.warn(
      "[extract] the ocria-nano OCR model is not installed, so lecture file extraction will fail. Run `lit models pull ocria-nano`, or set LITEPARSE_MODEL_DIR to the directory containing it.",
    )
  }

  if (!sttInstalled()) {
    console.log(
      "[stt] the local Orukeet model is not installed. Speech conversion can still use the browser or OpenRouter; run `pnpm stt:model` to add it.",
    )
  }

  recoverInterruptedJobs()
    .then((count) => {
      if (count > 0) console.log(`[jobs] marked ${count} interrupted job(s) from the last run`)
    })
    .catch((error: Error) => {
      console.error(`[jobs] could not reconcile interrupted jobs: ${error.message}`)
    })

  failInterruptedExtractions()
    .then((count) => {
      if (count > 0) console.log(`[lectures] marked ${count} interrupted extraction(s) as failed`)
    })
    .catch((error: Error) => {
      console.error(`[lectures] could not reconcile interrupted extractions: ${error.message}`)
    })

  runRetentionCleanup()
    .then((removed) => {
      if (removed > 0) console.log(`[jobs] removed ${removed} job row(s) past their retention`)
    })
    .catch((error: Error) => {
      console.error(`[jobs] could not apply job retention: ${error.message}`)
    })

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
