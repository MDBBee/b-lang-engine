/**
 * Read-only. What a retention cutoff would remove from `jobs`, without removing it.
 *
 * Run before cleanup is wired in: `tsx watch` restarts on save, so the first run of a live
 * cleanup happens the moment the file is written, and nothing should be deleted by surprise.
 */
import { and, inArray, lt, sql } from "drizzle-orm"
import { db } from "../src/core/database/index.js"
import { jobs } from "../src/core/database/schema.js"
import { FINISHED_STATUSES } from "../src/core/jobs/queue.js"

const days = Number(process.argv[2] ?? 5)
const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000)

const [all] = await db.select({ count: sql<number>`count(*)::int` }).from(jobs)

const doomed = await db
  .select({ status: jobs.status, type: jobs.type, createdAt: jobs.createdAt })
  .from(jobs)
  .where(and(inArray(jobs.status, [...FINISHED_STATUSES]), lt(jobs.createdAt, cutoff)))

const live = await db
  .select({ count: sql<number>`count(*)::int` })
  .from(jobs)
  .where(and(inArray(jobs.status, ["queued", "running"]), lt(jobs.createdAt, cutoff)))

console.log(`retention ${days} days — cutoff ${cutoff.toISOString()}`)
console.log(`  rows in jobs:        ${all?.count ?? 0}`)
console.log(`  would be deleted:    ${doomed.length}`)
console.log(`  older but still live: ${live[0]?.count ?? 0} (never deleted)`)

if (doomed.length > 0) {
  const byStatus = new Map<string, number>()
  for (const row of doomed) byStatus.set(row.status, (byStatus.get(row.status) ?? 0) + 1)
  console.log(`  by status:           ${[...byStatus].map(([s, n]) => `${s}=${n}`).join(", ")}`)
  console.log(`  oldest:              ${doomed.at(-1)?.createdAt.toISOString()}`)
}

process.exit(0)
