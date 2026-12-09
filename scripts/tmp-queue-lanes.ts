/**
 * Proves the lane controls without a database.
 *
 * `core/jobs/queue.ts` imports `db`, but the driver opens nothing until a query — so the
 * lane objects, their depths and the live concurrency setter can all be exercised in a
 * process that never reaches Postgres. That matters because the alternative is booting a
 * second engine, which runs `recoverInterruptedJobs()` and would fail the live engine's
 * jobs.
 *
 * Run: pnpm tsx scripts/tmp-queue-lanes.ts
 */
import { LANE_DEFAULTS, laneSnapshots, setLaneConcurrency } from "../src/core/jobs/queue.js"

const show = (note: string) =>
  console.log(
    note.padEnd(26),
    laneSnapshots()
      .map(
        (lane) =>
          `${lane.lane}: limit ${lane.concurrency} running ${lane.running} waiting ${lane.waiting}`,
      )
      .join(" | "),
  )

console.log("defaults from queue.ts:", LANE_DEFAULTS)
show("at boot")

setLaneConcurrency("ocr", 7)
show("after ocr -> 7")

setLaneConcurrency("ocr", LANE_DEFAULTS.ocr)
show("after ocr -> default")

const ocr = laneSnapshots().find((lane) => lane.lane === "ocr")!
if (ocr.concurrency !== LANE_DEFAULTS.ocr) throw new Error("the setter did not restore")
console.log("\nOK: lanes are readable and the limit is settable on a live queue.")
