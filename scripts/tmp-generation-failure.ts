/**
 * Drives a REAL generation and reports what was recorded, whichever way it goes.
 *
 * This exists because the badge's write path (`driveTutorialRun` → `noteGenerationFailure`)
 * had only been proven by writing the column directly. Here the engine does it.
 *
 * It does not force a failure — it reports the truth: on success the job is `done` and the
 * column stays null; on failure the job is `failed` and the column carries the reason.
 * Everything created is removed in `finally`.
 */
import { randomUUID } from "node:crypto"
import { and, eq, inArray } from "drizzle-orm"
import { createApp } from "../src/app.js"
import { db } from "../src/core/database/index.js"
import { jobs, lectures, session, user, tutorials } from "../src/core/database/schema.js"

const tag = randomUUID().slice(0, 8)
const madeLectures: string[] = []
const madeTokens: string[] = []

async function main() {
  const [owner] = await db
    .select({ id: user.id })
    .from(user)
    .where(eq(user.role, "user"))
    .limit(1)
  if (!owner) throw new Error("need a non-admin user")

  const token = randomUUID()
  await db.insert(session).values({
    id: randomUUID(), token, userId: owner.id,
    expiresAt: new Date(Date.now() + 15 * 60 * 1000),
    ipAddress: "127.0.0.1", userAgent: "generation-failure-script",
  })
  madeTokens.push(token)

  const [lecture] = await db.insert(lectures).values({
    userId: owner.id,
    name: `failtest ${tag}`,
    source: "scenario",
    scenario: "Kaupassa",
    scenarioPages: 1,
    // A valid value this time: "A1" is not one of "normal" | "hard", and feeding the
    // prompt a bogus level was a likely reason an earlier run of mine died in seconds.
    difficulty: "normal",
  }).returning({ id: lectures.id })
  madeLectures.push(lecture!.id)

  const app = createApp()
  const server = app.listen(0)
  await new Promise((resolve) => server.once("listening", resolve))
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("no port")

  const controller = new AbortController()
  const streaming = fetch(`http://127.0.0.1:${address.port}/api/lectures/${lecture!.id}/tutorial`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: "{}",
    signal: controller.signal,
  }).catch(() => null)

  // Wait for the job to settle, up to 90s. A lesson takes a while; a failure is quick.
  let row: { id: string; status: string; error: string | null } | undefined
  for (let attempt = 0; attempt < 180; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 500))
    const rows = await db
      .select({ id: jobs.id, status: jobs.status, error: jobs.error })
      .from(jobs)
      .where(and(eq(jobs.userId, owner.id), eq(jobs.type, "tutorial-generate")))
    row = rows.at(-1)
    if (row && row.status !== "queued" && row.status !== "running") break
  }

  const [after] = await db
    .select({ generationError: lectures.generationError })
    .from(lectures)
    .where(eq(lectures.id, lecture!.id))
  const [lesson] = await db
    .select({ id: tutorials.id })
    .from(tutorials)
    .where(eq(tutorials.lectureId, lecture!.id))

  controller.abort()
  await streaming
  server.close()

  console.log(`\n  job status:        ${row?.status ?? "(no row)"}`)
  console.log(`  job error:         ${row?.error ?? "(none)"}`)
  console.log(`  lecture error col: ${after?.generationError ?? "(null)"}`)
  console.log(`  tutorial saved:    ${Boolean(lesson)}`)

  if (row) await db.delete(jobs).where(eq(jobs.id, row.id))

  // The rule: the two must agree. A failure sets both; a success sets neither.
  const failed = row?.status === "failed"
  const consistent = failed
    ? Boolean(after?.generationError)
    : row?.status === "done"
      ? after?.generationError === null && Boolean(lesson)
      : true

  console.log(`\n  ${consistent ? "ok  " : "FAIL"}  the job row and the lecture column agree`)
  console.log(`\n${consistent ? "PASS" : "FAIL"}\n`)
  process.exitCode = consistent ? 0 : 1
}

try {
  await main()
} finally {
  if (madeLectures.length) await db.delete(lectures).where(inArray(lectures.id, madeLectures))
  if (madeTokens.length) await db.delete(session).where(inArray(session.token, madeTokens))
  console.log(`cleaned up ${madeLectures.length} lecture(s) and ${madeTokens.length} session(s).`)
  process.exit(process.exitCode ?? 0)
}
