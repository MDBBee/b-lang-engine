/**
 * Smoke test for the job queue, without the HTTP layer.
 *
 * Proves the things the tray depends on: the row is written before the work starts, the
 * caller is not blocked, progress reaches a watcher without a query, the lane limit
 * actually holds work back, a failure is recorded rather than thrown, and cancellation
 * aborts the work.
 *
 * Cleans up after itself. Run: pnpm tsx scripts/tmp-jobs-smoke.ts
 */
import { eq, inArray } from "drizzle-orm"
import { db } from "../src/core/database/index.js"
import { jobs, user } from "../src/core/database/schema.js"
import {
  enqueueJob,
  listJobs,
  watchJobs,
  cancelJob,
  laneDepths,
  recoverInterruptedJobs,
} from "../src/core/jobs/queue.js"

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const created: string[] = []
let failures = 0

function check(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "  ok  " : "  FAIL"}  ${label}${detail ? `  — ${detail}` : ""}`)
  if (!pass) failures += 1
}

const [someone] = await db.select({ id: user.id, email: user.email }).from(user).limit(1)
if (!someone) {
  console.error("No users in the database — cannot test a user-scoped queue.")
  process.exit(1)
}
const userId = someone.id
console.log(`\nusing user ${someone.email}\n`)

// --- 1. enqueue returns before the work runs, and progress reaches a watcher ----------
console.log("1. enqueue is non-blocking, progress is observed")

const changes: string[] = []
const unwatch = watchJobs(userId, (change) => changes.push(change))

let workStarted = false
const started = Date.now()
const { id } = await enqueueJob(
  { userId, type: "taxi-generate", label: "smoke: 3 questions", total: 3 },
  async ({ onProgress }) => {
    workStarted = true
    for (let done = 1; done <= 3; done += 1) {
      await sleep(60)
      onProgress(done)
    }
    return { smoke: true, questions: 3 }
  },
)
created.push(id)

check("enqueueJob returned quickly", Date.now() - started < 400, `${Date.now() - started}ms`)
check("work had not finished when enqueue returned", !workStarted || changes.length < 5)

const queuedRow = await db.select().from(jobs).where(eq(jobs.id, id))
check("row exists immediately", queuedRow.length === 1, `status=${queuedRow[0]?.status}`)

await sleep(500)

check("progress events were emitted", changes.filter((c) => c === "progress").length === 3,
  `${changes.filter((c) => c === "progress").length} of 3`)
check("status events were emitted", changes.filter((c) => c === "status").length >= 3,
  `${changes.filter((c) => c === "status").length}`)

const [done] = await db.select().from(jobs).where(eq(jobs.id, id))
check("status is done", done?.status === "done", `status=${done?.status}`)
check("result was stored", JSON.stringify(done?.result) === JSON.stringify({ smoke: true, questions: 3 }),
  JSON.stringify(done?.result))
check("startedAt and finishedAt set", Boolean(done?.startedAt && done?.finishedAt))

const listed = await listJobs(userId)
check("listJobs includes it", listed.some((job) => job.id === id))
check("finished job reports no live progress", listed.find((job) => job.id === id)?.done === 0)

unwatch()

// --- 2. a thrown error is recorded, not propagated ------------------------------------
console.log("\n2. failure is recorded on the row")

const { id: failId } = await enqueueJob(
  { userId, type: "taxi-generate", label: "smoke: fails" },
  async () => {
    throw new Error("deliberate smoke failure")
  },
)
created.push(failId)
await sleep(400)

const [failed] = await db.select().from(jobs).where(eq(jobs.id, failId))
check("status is failed", failed?.status === "failed", `status=${failed?.status}`)
check("error message stored", failed?.error === "deliberate smoke failure", String(failed?.error))

// --- 3. the voice lane holds work back at 2 -------------------------------------------
console.log("\n3. lane concurrency is enforced (voice = 2)")

let peak = 0
let active = 0

// Enqueued together, and each unit of work outlasts a database round trip. Enqueueing in
// a loop and sleeping 150ms measured nothing: every insert costs ~180ms against Neon, so
// one job finished before the next was even submitted.
const voiceResults = await Promise.all(
  [0, 1, 2, 3, 4].map((n) =>
    enqueueJob({ userId, type: "tts-synthesize", label: `smoke: voice ${n}` }, async () => {
      active += 1
      peak = Math.max(peak, active)
      await sleep(500)
      active -= 1
      return null
    }),
  ),
)
const voiceIds = voiceResults.map((result) => result.id)
created.push(...voiceIds)

await sleep(300)
const depths = laneDepths()
check("voice lane shows work waiting", depths.voice!.waiting > 0,
  `running=${depths.voice!.running} waiting=${depths.voice!.waiting}`)

await sleep(3000)
check("exactly 2 voice jobs ran at once", peak === 2, `peak=${peak}`)
check("all 5 voice jobs finished", active === 0, `still active=${active}`)

// --- 4. cancellation aborts the work --------------------------------------------------
console.log("\n4. cancel aborts the work")

async function statusOf(jobId: string): Promise<string | undefined> {
  const [row] = await db.select({ status: jobs.status }).from(jobs).where(eq(jobs.id, jobId))
  return row?.status
}

/** Waits for a real status rather than guessing, since each transition is a round trip. */
async function waitForStatus(jobId: string, want: string, tries = 40): Promise<boolean> {
  for (let n = 0; n < tries; n += 1) {
    if ((await statusOf(jobId)) === want) return true
    await sleep(50)
  }
  return false
}

let sawAbort = false
const { id: cancelId } = await enqueueJob(
  { userId, type: "taxi-generate", label: "smoke: cancelled" },
  async ({ signal }) => {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, 5000)
      signal.addEventListener("abort", () => {
        clearTimeout(timer)
        sawAbort = true
        reject(new Error("cancelled"))
      })
    })
    return null
  },
)
created.push(cancelId)

check("job reached running", await waitForStatus(cancelId, "running"))
check("cancelJob found the running job", cancelJob(cancelId) === true)
check("it becomes cancelled", await waitForStatus(cancelId, "cancelled"), `status=${await statusOf(cancelId)}`)
check("the work saw the abort signal", sawAbort)

const [cancelled] = await db.select().from(jobs).where(eq(jobs.id, cancelId))
check("no error recorded for a cancelled job", cancelled?.error === null, String(cancelled?.error))
check("cancelJob on a finished job returns false", cancelJob(cancelId) === false)

// --- 4b. cancelling a job that has not started yet ------------------------------------
console.log("\n4b. a job cancelled while still queued never runs")

let ranWhileQueued = false
const blockers = await Promise.all(
  [0, 1].map(() =>
    enqueueJob({ userId, type: "tts-synthesize", label: "smoke: lane blocker" }, async () => {
      await sleep(1200)
      return null
    }),
  ),
)
const { id: waitingId } = await enqueueJob(
  { userId, type: "tts-synthesize", label: "smoke: cancelled while queued" },
  async () => {
    ranWhileQueued = true
    return null
  },
)
created.push(...blockers.map((b) => b.id), waitingId)

await sleep(300)
check("the third voice job is still queued", (await statusOf(waitingId)) === "queued",
  `status=${await statusOf(waitingId)}`)
check("cancelJob works on a queued job", cancelJob(waitingId) === true)
check("it becomes cancelled", await waitForStatus(waitingId, "cancelled"), `status=${await statusOf(waitingId)}`)
check("its work never ran", !ranWhileQueued)

// --- 5. boot recovery strands nothing silently ----------------------------------------
console.log("\n5. boot recovery marks unfinished jobs interrupted")

const [stranded] = await db
  .insert(jobs)
  .values({ userId, type: "taxi-generate", label: "smoke: pretend survivor", status: "running" })
  .returning({ id: jobs.id })
created.push(stranded!.id)

const recovered = await recoverInterruptedJobs()
check("recovery reported at least one", recovered >= 1, `${recovered}`)
const [afterBoot] = await db.select().from(jobs).where(eq(jobs.id, stranded!.id))
check("it is failed with 'interrupted'", afterBoot?.status === "failed" && afterBoot?.error === "interrupted",
  `${afterBoot?.status}/${afterBoot?.error}`)

// --- cleanup --------------------------------------------------------------------------
await db.delete(jobs).where(inArray(jobs.id, created))
const left = await db.select({ id: jobs.id }).from(jobs).where(inArray(jobs.id, created))
console.log(`\ncleaned up ${created.length} test rows (${left.length} left behind)`)

console.log(failures === 0 ? "\nALL CHECKS PASSED\n" : `\n${failures} CHECK(S) FAILED\n`)
process.exit(failures === 0 ? 0 : 1)
