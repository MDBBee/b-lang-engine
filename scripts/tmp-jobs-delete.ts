/**
 * Proves the admin delete and retention rules on rows this script creates and then
 * removes. Touches no existing job.
 *
 * Two rules, and they pull in opposite directions:
 *
 * 1. **A finished job's row may go, a live one's may not.** In this queue the row *is* the
 *    job — the SSE list, the progress lookup and the cancel path all read it — so deleting
 *    one mid-flight would leave work running that nothing could report on or stop.
 * 2. **The admin delete is deliberately NOT owner-scoped.** The history it serves lists
 *    every user's jobs, so scoping it would silently match nothing for precisely the rows
 *    an admin opened that screen to clear. This is the reverse of what this script
 *    asserted while the surface was owner-scoped.
 *
 * Retention is checked against a cutoff in 2001 on rows backdated to 2000, so it can only
 * ever match rows created here — never real data.
 *
 * Run: pnpm tsx scripts/tmp-jobs-delete.ts
 */
import { inArray } from "drizzle-orm"
import { db } from "../src/core/database/index.js"
import { jobs, user } from "../src/core/database/schema.js"
import { listAllJobs } from "../src/core/jobs/queue.js"
import { deleteJobsAsAdmin, deleteJobsOlderThan } from "../src/modules/jobs/service.js"

const STATUSES = ["done", "failed", "cancelled", "running", "queued"] as const

const ANCIENT = new Date("2000-01-01T00:00:00Z")
const CUTOFF = new Date("2001-01-01T00:00:00Z")

async function main() {
  const people = await db.select({ id: user.id, email: user.email }).from(user).limit(2)
  const owner = people[0]
  if (!owner) throw new Error("no user to own the test rows")
  const second = people[1]

  // ---- case 1: the admin delete reaches another user's rows -------------------------
  const mine = await db
    .insert(jobs)
    .values(
      STATUSES.map((status) => ({
        userId: owner.id,
        type: "tts-synthesize",
        status,
        label: `delete-test ${status}`,
        total: 1,
      })),
    )
    .returning({ id: jobs.id, status: jobs.status })

  console.log(`\ncreated ${mine.length} rows: ${mine.map((row) => row.status).join(", ")}`)

  let foreignId: string | null = null
  if (second) {
    const [foreign] = await db
      .insert(jobs)
      .values({
        userId: second.id,
        type: "tts-synthesize",
        status: "done",
        label: "delete-test foreign",
        total: 1,
      })
      .returning({ id: jobs.id })
    foreignId = foreign!.id
    console.log(`created 1 finished row under another user (${second.id.slice(0, 8)}…)`)
  } else {
    console.log("only one user in the database — the cross-user case cannot be checked")
  }

  const ids = mine.map((row) => row.id)
  const asked = foreignId ? [...ids, foreignId] : ids

  const result = await deleteJobsAsAdmin(asked)

  const left = await db
    .select({ id: jobs.id, status: jobs.status })
    .from(jobs)
    .where(inArray(jobs.id, asked))

  const survivors = left
    .filter((row) => ids.includes(row.id))
    .map((row) => row.status)
    .sort()
  // The reversal: this row belongs to someone else and MUST now be gone.
  const foreignDeleted = foreignId ? !left.some((row) => row.id === foreignId) : true

  const expectedDeleted = foreignId ? 4 : 3
  console.log(`\nadmin delete`)
  console.log(`  asked to delete:   ${asked.length}`)
  console.log(`  deleted:           ${result.deleted} (expect ${expectedDeleted})`)
  console.log(`  skipped:           ${result.skipped} (expect 2 — running, queued)`)
  console.log(`  still there:       ${survivors.join(", ")}`)
  console.log(`  other user's finished row deleted: ${foreignDeleted} (expect true)`)

  // ---- case 2: retention removes finished rows past a cutoff, never live ones -------
  const backdated = await db
    .insert(jobs)
    .values(
      STATUSES.map((status) => ({
        userId: owner.id,
        type: "tts-synthesize",
        status,
        label: `retention-test ${status}`,
        total: 1,
        createdAt: ANCIENT,
      })),
    )
    .returning({ id: jobs.id })

  const swept = await deleteJobsOlderThan(CUTOFF)

  const afterSweep = await db
    .select({ status: jobs.status })
    .from(jobs)
    .where(inArray(jobs.id, backdated.map((row) => row.id)))
  const sweptSurvivors = afterSweep.map((row) => row.status).sort()

  console.log(`\nretention (cutoff ${CUTOFF.toISOString().slice(0, 10)})`)
  console.log(`  backdated rows:    ${backdated.length}`)
  console.log(`  removed:           ${swept} (expect 3 — only this script's finished rows)`)
  console.log(`  still there:       ${sweptSurvivors.join(", ")} (expect queued, running)`)

  // ---- case 3: the admin listing carries whose job it is ----------------------------
  const listed = await listAllJobs(50)
  const owners = new Set(listed.map((job) => job.userId))
  const anyEmail = listed.some((job) => job.userEmail !== null)
  console.log(`\nadmin listing`)
  console.log(`  rows:              ${listed.length}`)
  console.log(`  distinct owners:   ${owners.size}`)
  console.log(`  carries an email:  ${anyEmail} (expect true)`)

  // Only the rows this script inserted.
  await db.delete(jobs).where(inArray(jobs.id, [...asked, ...backdated.map((row) => row.id)]))
  console.log(`\ncleaned up every row this script created.\n`)

  const passed =
    result.deleted === expectedDeleted &&
    result.skipped === 2 &&
    survivors.join(",") === "queued,running" &&
    foreignDeleted &&
    swept === 3 &&
    sweptSurvivors.join(",") === "queued,running" &&
    anyEmail
  console.log(passed ? "PASS" : "FAIL")
  if (!passed) process.exitCode = 1
}

void main()
