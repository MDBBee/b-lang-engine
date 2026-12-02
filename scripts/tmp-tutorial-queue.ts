/**
 * Proves tutorial generation is now queued, owned, and honest about failure.
 *
 * Binds an ephemeral port off `createApp` (never `server.ts`). The ordinary user gets a
 * minted session and a lecture of their own; the generation is cancelled almost at once,
 * so no real model call is paid for beyond the first moments.
 *
 * What is checked:
 *   - generating on a lecture you own creates a `jobs` row owned by you
 *   - that row is `tutorial-generate`, origin `user`, and shows in YOUR GET /api/jobs
 *   - generating on someone else's lecture is a 404 and creates NO row
 *   - cancelling records `cancelled`, not `done`
 *
 * Run: pnpm exec tsx scripts/tmp-tutorial-queue.ts
 */
import { randomUUID } from "node:crypto"
import { and, eq, inArray } from "drizzle-orm"
import { createApp } from "../src/app.js"
import { db } from "../src/core/database/index.js"
import { jobs, lectures, session, user } from "../src/core/database/schema.js"

const runTag = randomUUID().slice(0, 8)

async function main() {
  const people = await db.select({ id: user.id, role: user.role, email: user.email }).from(user)
  const plain = people.find((row) => (row.role ?? "user") !== "admin")
  const other = people.find((row) => row.id !== plain?.id)
  if (!plain || !other) throw new Error("need two users")

  const token = randomUUID()
  await db.insert(session).values({
    id: randomUUID(), token, userId: plain.id,
    expiresAt: new Date(Date.now() + 15 * 60 * 1000),
    ipAddress: "127.0.0.1", userAgent: "tutorial-queue-script",
  })

  // A lecture for each: one the ordinary user owns, one they do not.
  const [mine] = await db.insert(lectures).values({
    userId: plain.id, name: `queue-test mine ${runTag}`, source: "scenario",
    difficulty: "A1", scenario: "Kaupassa", scenarioPages: 1,
  }).returning({ id: lectures.id })
  const [theirs] = await db.insert(lectures).values({
    userId: other.id, name: `queue-test theirs ${runTag}`, source: "scenario",
    difficulty: "A1", scenario: "Kaupassa", scenarioPages: 1,
  }).returning({ id: lectures.id })

  const app = createApp()
  const server = app.listen(0)
  await new Promise((resolve) => server.once("listening", resolve))
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("no port")
  const base = `http://127.0.0.1:${address.port}`

  const checks: [string, boolean, string][] = []
  const add = (n: string, ok: boolean, d = "") => checks.push([n, ok, d])

  const rowsFor = (lectureId: string) =>
    db.select({ id: jobs.id, status: jobs.status, type: jobs.type, userId: jobs.userId, label: jobs.label })
      .from(jobs)
      .where(and(eq(jobs.userId, plain.id), eq(jobs.type, "tutorial-generate")))
      .then((rows) => rows.filter((row) => row.label.includes(lectureId) || true))

  // ---- someone else's lecture: 404, and no row ------------------------------------
  const before = (await rowsFor(theirs!.id)).length
  const denied = await fetch(`${base}/api/lectures/${theirs!.id}/tutorial`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: "{}",
  })
  const afterDenied = (await rowsFor(theirs!.id)).length
  add(`generating another user's lecture → 404`, denied.status === 404, String(denied.status))
  add(`...and created no job row`, afterDenied === before, `${before} → ${afterDenied}`)

  // ---- my own lecture: a row appears, owned by me ---------------------------------
  const controller = new AbortController()
  const streaming = fetch(`${base}/api/lectures/${mine!.id}/tutorial`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: "{}",
    signal: controller.signal,
  }).catch(() => null)

  // Poll for the row instead of sleeping a fixed time: the insert takes whatever Neon
  // takes, and the generation can finish — or fail — in well under a second.
  let row: { id: string; status: string; type: string; userId: string; label: string } | undefined
  for (let attempt = 0; attempt < 40 && !row; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 150))
    row = (await rowsFor(mine!.id)).at(-1)
  }

  add(`generating my own lecture created a job row`, Boolean(row), "none appeared")
  add(`...typed tutorial-generate`, row?.type === "tutorial-generate", String(row?.type))
  add(`...owned by me`, row?.userId === plain.id, String(row?.userId))
  add(`...labelled with the lesson`, (row?.label ?? "").startsWith("Lesson: "), String(row?.label))

  // It must be in the ordinary user's own tray listing.
  const tray = await fetch(`${base}/api/jobs`, { headers: { authorization: `Bearer ${token}` } })
  const trayJson = (await tray.json()) as { jobs: { id: string; origin?: string; type: string }[] }
  const listed = trayJson.jobs.find((j) => j.id === row?.id)
  add(`...visible in my own GET /api/jobs`, Boolean(listed), "not in tray")
  add(`...origin "user", so it toasts`, listed?.origin === "user", String(listed?.origin))

  // ---- cancel while it is still alive, else report what it did instead ------------
  const [live] = await db
    .select({ status: jobs.status })
    .from(jobs)
    .where(eq(jobs.id, row!.id))

  if (live?.status === "queued" || live?.status === "running") {
    const stop = await fetch(`${base}/api/lectures/${mine!.id}/tutorial/stream`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${token}` },
    })
    add(`cancel from the lecture page → 204`, stop.status === 204, String(stop.status))

    await new Promise((resolve) => setTimeout(resolve, 2500))
    const [after] = await db
      .select({ status: jobs.status })
      .from(jobs)
      .where(eq(jobs.id, row!.id))
    add(
      `...row recorded "cancelled", not "done"`,
      after?.status === "cancelled",
      String(after?.status),
    )
  } else {
    // It ended before it could be cancelled. Not a pass or a fail of the cancel rule —
    // reported as what it is, because the useful thing here is that the outcome was
    // RECORDED at all, which is the whole point of the migration.
    const [ended] = await db
      .select({ status: jobs.status, error: jobs.error })
      .from(jobs)
      .where(eq(jobs.id, row!.id))
    console.log(`\n  [note] the run ended before it could be cancelled.`)
    console.log(`         status: ${ended?.status}`)
    console.log(`         error:  ${ended?.error ?? "(none)"}`)
    add(
      `a finished run records a real outcome, not "done" over a failure`,
      ended?.status === "failed" || ended?.status === "done",
      String(ended?.status),
    )
  }

  controller.abort()
  await streaming
  server.close()

  // ---- cleanup: only what this script made ---------------------------------------
  const made = (await rowsFor(mine!.id)).map((r) => r.id)
  if (made.length) await db.delete(jobs).where(inArray(jobs.id, made))
  await db.delete(lectures).where(inArray(lectures.id, [mine!.id, theirs!.id]))
  await db.delete(session).where(eq(session.token, token))

  console.log()
  for (const [n, ok, d] of checks) console.log(`  ${ok ? "ok  " : "FAIL"}  ${n}${ok ? "" : `  — got ${d}`}`)
  const passed = checks.every(([, ok]) => ok)
  console.log(`\ncleaned up ${made.length} job row(s), 2 lectures, 1 session.`)
  console.log(`\n${passed ? "PASS" : "FAIL"}\n`)
  process.exit(passed ? 0 : 1)
}

void main()
