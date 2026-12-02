/**
 * Proves the jobs surfaces are walled off: an ordinary user sees their own tray and
 * nothing else, and cannot reach any admin surface.
 *
 * Binds an ephemeral port off `createApp` (never `server.ts`), so it needs no dev server
 * and no boot-time retention sweep runs. Sessions are minted directly and removed at the
 * end; the `bearer()` plugin accepts a session token, which is how the MCP server already
 * authenticates, so no cookie handling is needed.
 *
 * The checks that matter:
 *   - a signed-out caller gets 401 everywhere
 *   - an ordinary user gets 403 on /history, DELETE and /retention
 *   - an ordinary user's GET /api/jobs contains ONLY their own rows, and carries no email
 *   - an admin's /history does contain another user's row, with the owner's email
 *
 * Run: pnpm exec tsx scripts/tmp-jobs-access.ts
 */
import { randomUUID } from "node:crypto"
import { eq, inArray } from "drizzle-orm"
import { createApp } from "../src/app.js"
import { db } from "../src/core/database/index.js"
import { jobs, session, user } from "../src/core/database/schema.js"

type Probe = { status: number; json: unknown }

async function main() {
  const people = await db.select({ id: user.id, role: user.role, email: user.email }).from(user)
  const plain = people.find((row) => (row.role ?? "user") !== "admin")
  const admin = people.find((row) => row.role === "admin")
  if (!plain || !admin) throw new Error("need one admin and one non-admin user")

  // ---- a job for each, so "only mine" is a claim with something to exclude ----------
  const made = await db
    .insert(jobs)
    .values([
      { userId: plain.id, type: "tts-synthesize", status: "done", label: "access-test mine", total: 1 },
      { userId: admin.id, type: "tts-synthesize", status: "done", label: "access-test theirs", total: 1 },
    ])
    .returning({ id: jobs.id, userId: jobs.userId })

  const mineId = made.find((row) => row.userId === plain.id)!.id
  const theirsId = made.find((row) => row.userId === admin.id)!.id

  const tokens: string[] = []
  async function mint(userId: string): Promise<string> {
    const token = randomUUID()
    await db.insert(session).values({
      id: randomUUID(),
      token,
      userId,
      expiresAt: new Date(Date.now() + 15 * 60 * 1000),
      ipAddress: "127.0.0.1",
      userAgent: "access-script",
    })
    tokens.push(token)
    return token
  }

  const plainToken = await mint(plain.id)
  const adminToken = await mint(admin.id)

  const app = createApp()
  const server = app.listen(0)
  await new Promise((resolve) => server.once("listening", resolve))
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("no port")
  const base = `http://127.0.0.1:${address.port}`

  async function probe(
    method: string,
    path: string,
    token: string | null,
    body?: unknown,
  ): Promise<Probe> {
    const headers: Record<string, string> = {}
    if (token) headers.authorization = `Bearer ${token}`
    if (body) headers["content-type"] = "application/json"

    const response = await fetch(`${base}${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    })
    const text = await response.text()
    let json: unknown = text.slice(0, 160)
    try {
      json = JSON.parse(text)
    } catch {
      // Left as the truncated text; only the status matters for the guard cases.
    }
    return { status: response.status, json }
  }

  const checks: [string, boolean, string][] = []
  const add = (name: string, ok: boolean, detail: string) => checks.push([name, ok, detail])

  // ---- signed out -------------------------------------------------------------------
  for (const [method, path] of [
    ["GET", "/api/jobs"],
    ["GET", "/api/jobs/history"],
    ["GET", "/api/jobs/retention"],
  ] as const) {
    const out = await probe(method, path, null)
    add(`signed out ${method} ${path} → 401`, out.status === 401, String(out.status))
  }

  // ---- ordinary user: own tray yes, admin surfaces no --------------------------------
  const ownTray = await probe("GET", "/api/jobs", plainToken)
  const listed = (ownTray.json as { jobs?: { id: string; userId?: string; userEmail?: string }[] })
    .jobs ?? []

  add(`user GET /api/jobs → 200`, ownTray.status === 200, String(ownTray.status))
  add(
    `user's tray contains their own job`,
    listed.some((job) => job.id === mineId),
    `${listed.length} rows`,
  )
  add(
    `user's tray does NOT contain another user's job`,
    !listed.some((job) => job.id === theirsId),
    `looked for ${theirsId.slice(0, 8)}…`,
  )
  add(
    `user's tray leaks no owner id or email`,
    listed.every((job) => job.userId === undefined && job.userEmail === undefined),
    "no userId/userEmail on any row",
  )

  // Reading the history is open to every user and scoped to them: without it an ordinary
  // user has nowhere to see their own work, because audio warming is silent and clears
  // itself from the tray the moment it finishes.
  const history = await probe("GET", "/api/jobs/history", plainToken)
  const ownHistory = (history.json as {
    jobs?: { id: string; userId?: string; userEmail?: string }[]
    scope?: string
  })

  add(`user GET /api/jobs/history → 200`, history.status === 200, String(history.status))
  add(`user's history is scoped "own"`, ownHistory.scope === "own", String(ownHistory.scope))
  add(
    `user's history contains their own job`,
    (ownHistory.jobs ?? []).some((job) => job.id === mineId),
    `${(ownHistory.jobs ?? []).length} rows`,
  )
  add(
    `user's history does NOT contain another user's job`,
    !(ownHistory.jobs ?? []).some((job) => job.id === theirsId),
    `looked for ${theirsId.slice(0, 8)}…`,
  )
  add(
    `user's history leaks no owner id or email`,
    (ownHistory.jobs ?? []).every((job) => job.userId === undefined && job.userEmail === undefined),
    "no userId/userEmail on any row",
  )

  const removal = await probe("DELETE", "/api/jobs", plainToken, { ids: [theirsId] })
  add(`user DELETE /api/jobs → 403`, removal.status === 403, String(removal.status))

  const readWindow = await probe("GET", "/api/jobs/retention", plainToken)
  add(`user GET /api/jobs/retention → 403`, readWindow.status === 403, String(readWindow.status))

  const writeWindow = await probe("PATCH", "/api/jobs/retention", plainToken, { days: 30 })
  add(`user PATCH /api/jobs/retention → 403`, writeWindow.status === 403, String(writeWindow.status))

  // The delete must have been refused in fact, not just in status.
  const survived = await db.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, theirsId))
  add(`the refused delete left the row alone`, survived.length === 1, `${survived.length} row`)

  // ---- a cancel on someone else's job is "not found", never "forbidden" -------------
  const cancel = await probe("POST", `/api/jobs/${theirsId}/cancel`, plainToken)
  add(
    `user cancelling another's job → 404, not 403`,
    cancel.status === 404,
    String(cancel.status),
  )

  // ---- the stream is the tray's real source, so it is scoped too --------------------
  // Its first frame is the full list. Read just that, then abort: the connection is
  // long-lived by design and would otherwise hold this script open.
  const controller = new AbortController()
  const stream = await fetch(`${base}/api/jobs/stream`, {
    headers: { authorization: `Bearer ${plainToken}` },
    signal: controller.signal,
  })

  let firstFrame = ""
  const reader = stream.body!.getReader()
  const decoder = new TextDecoder()
  while (!firstFrame.includes("\n\n")) {
    const { value, done } = await reader.read()
    if (done) break
    firstFrame += decoder.decode(value, { stream: true })
  }
  controller.abort()

  add(`stream opens for a signed-in user`, stream.status === 200, String(stream.status))
  add(
    `stream's first frame carries their own job`,
    firstFrame.includes(mineId),
    "own id present",
  )
  add(
    `stream's first frame does NOT carry another user's job`,
    !firstFrame.includes(theirsId),
    `looked for ${theirsId.slice(0, 8)}…`,
  )
  add(
    `stream leaks no email`,
    !firstFrame.includes("userEmail") && !firstFrame.includes(admin.email),
    "no userEmail, no admin address",
  )

  const streamOut = await fetch(`${base}/api/jobs/stream`)
  add(`signed out stream → 401`, streamOut.status === 401, String(streamOut.status))

  // ---- admin: sees everyone ---------------------------------------------------------
  const adminHistory = await probe("GET", "/api/jobs/history", adminToken)
  const adminPayload = adminHistory.json as {
    jobs?: { id: string; userEmail?: string | null }[]
    scope?: string
  }
  const all = adminPayload.jobs ?? []

  add(`admin GET /api/jobs/history → 200`, adminHistory.status === 200, String(adminHistory.status))
  add(`admin's history is scoped "all"`, adminPayload.scope === "all", String(adminPayload.scope))
  add(
    `admin history contains the other user's job`,
    all.some((job) => job.id === mineId),
    `${all.length} rows`,
  )
  add(
    `admin history carries the owner's email`,
    all.some((job) => job.id === mineId && typeof job.userEmail === "string"),
    "userEmail present",
  )

  const adminWindow = await probe("GET", "/api/jobs/retention", adminToken)
  add(
    `admin GET /api/jobs/retention → 200`,
    adminWindow.status === 200,
    JSON.stringify(adminWindow.json),
  )

  // ---- cleanup ----------------------------------------------------------------------
  server.close()
  await db.delete(jobs).where(inArray(jobs.id, made.map((row) => row.id)))
  await db.delete(session).where(inArray(session.token, tokens))

  console.log()
  for (const [name, ok, detail] of checks) {
    console.log(`  ${ok ? "ok  " : "FAIL"}  ${name}${ok ? "" : `  — got ${detail}`}`)
  }
  console.log(`\ncleaned up 2 job rows and ${tokens.length} sessions.`)

  const passed = checks.every(([, ok]) => ok)
  console.log(`\n${passed ? "PASS" : "FAIL"}\n`)
  process.exit(passed ? 0 : 1)
}

void main()
