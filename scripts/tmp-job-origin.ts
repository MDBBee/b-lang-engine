/**
 * Read-only. Confirms `listJobs` tags each job with an origin, which is what decides
 * whether the tray toasts it.
 *
 * Run: pnpm tsx scripts/tmp-job-origin.ts
 */
import { desc } from "drizzle-orm"
import { db } from "../src/core/database/index.js"
import { jobs } from "../src/core/database/schema.js"
import { jobOrigin, listJobs } from "../src/core/jobs/queue.js"

async function main() {
  for (const type of ["tts-synthesize", "taxi-generate", "test-generate", "lecture-extract"]) {
    console.log(`  ${type.padEnd(16)} → ${jobOrigin(type)}`)
  }

  const [recent] = await db
    .select({ userId: jobs.userId })
    .from(jobs)
    .orderBy(desc(jobs.createdAt))
    .limit(1)
  if (!recent) {
    console.log("\nno job rows to list\n")
    return
  }

  const listed = await listJobs(recent.userId, 5)
  console.log(`\nlistJobs payload (${listed.length} row(s)):`)
  for (const job of listed) {
    console.log(`  origin=${job.origin.padEnd(5)} type=${job.type.padEnd(16)} ${job.label}`)
  }
  console.log()
}

void main()
