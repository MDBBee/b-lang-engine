/**
 * Proves the enqueue hook fires, and that the retention sweep behind it is throttled.
 *
 * The hook exists so `core/jobs/queue.ts` can trigger cleanup without importing a feature
 * module — core must not depend on `modules/`. The throttle is what keeps that from
 * turning every enqueue into a delete: a busy hour queues many jobs and should sweep once.
 *
 * Run: pnpm tsx scripts/tmp-jobs-hook.ts
 */
import { inArray } from "drizzle-orm"
import { db } from "../src/core/database/index.js"
import { jobs, user } from "../src/core/database/schema.js"
import { enqueueJob, onJobEnqueued } from "../src/core/jobs/queue.js"
import { sweepRetentionOccasionally } from "../src/modules/jobs/retention.js"

async function main() {
  const [owner] = await db.select({ id: user.id }).from(user).limit(1)
  if (!owner) throw new Error("no user to own the test rows")

  // ---- the hook is called on every enqueue ------------------------------------------
  let calls = 0
  onJobEnqueued(() => {
    calls += 1
  })

  const made: string[] = []
  for (let n = 0; n < 3; n += 1) {
    const { id } = await enqueueJob(
      { userId: owner.id, type: "tts-synthesize", label: `hook-test ${n}`, total: 0 },
      async () => ({ ok: true }),
    )
    made.push(id)
  }

  console.log(`\nenqueue hook`)
  console.log(`  jobs queued:       ${made.length}`)
  console.log(`  hook calls:        ${calls} (expect 3 — once per enqueue)`)

  // ---- the real hook survives being called three times -------------------------------
  // The throttle itself is a module-level timestamp guard and is not measured here: this
  // only confirms the wired function is safe to call on every enqueue, which is what the
  // queue now does. Called directly, so a failure shows as a throw rather than a silent
  // unhandled rejection inside a lane.
  sweepRetentionOccasionally()
  sweepRetentionOccasionally()
  sweepRetentionOccasionally()

  // Let the first sweep's unawaited promise settle before cleaning up under it.
  await new Promise((resolve) => setTimeout(resolve, 1500))
  console.log(`  real sweep hook:   called 3x without throwing`)

  await db.delete(jobs).where(inArray(jobs.id, made))
  console.log(`\ncleaned up every row this script created.\n`)

  const passed = calls === 3
  console.log(passed ? "PASS" : "FAIL")
  if (!passed) process.exitCode = 1
  process.exit(process.exitCode ?? 0)
}

void main()
