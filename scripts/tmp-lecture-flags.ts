/**
 * Proves the library card has what it needs, and that a failure is not leaked.
 *
 * A failure is forced by writing `generationError` directly, so no model call is paid for.
 * Everything this creates is removed in `finally` — earlier scripts of mine crashed before
 * their cleanup and left orphan lectures in the live database.
 */
import { randomUUID } from "node:crypto"
import { eq, inArray } from "drizzle-orm"
import { db } from "../src/core/database/index.js"
import { lectures, user } from "../src/core/database/schema.js"
import { getUserLectures } from "../src/modules/lectures/service.js"

const tag = randomUUID().slice(0, 8)
const made: string[] = []

async function main() {
  const people = await db.select({ id: user.id, role: user.role }).from(user)
  const owner = people.find((p) => (p.role ?? "user") !== "admin")
  const admin = people.find((p) => p.role === "admin")
  if (!owner || !admin) throw new Error("need an admin and a non-admin")

  const [failed] = await db.insert(lectures).values({
    userId: owner.id, name: `flagtest failed ${tag}`, source: "scenario",
    scenario: "Kaupassa", scenarioPages: 1,
    generationError: "404 This model is unavailable for free",
  }).returning({ id: lectures.id })
  made.push(failed!.id)

  const [clean] = await db.insert(lectures).values({
    userId: owner.id, name: `flagtest clean ${tag}`, source: "scenario", scenario: "Bussissa", scenarioPages: 1,
  }).returning({ id: lectures.id })
  made.push(clean!.id)

  // An admin's SHARED lecture that failed: the owner's error must not reach the student.
  const [shared] = await db.insert(lectures).values({
    userId: admin.id, name: `flagtest shared ${tag}`, source: "scenario",
    scenario: "Asemalla", scenarioPages: 1, isDefault: true,
    generationError: "admin-only provider detail",
  }).returning({ id: lectures.id })
  made.push(shared!.id)

  const asOwner = await getUserLectures(owner.id)
  const mineFailed = asOwner.find((l) => l.id === failed!.id)
  const mineClean = asOwner.find((l) => l.id === clean!.id)
  const theirShared = asOwner.find((l) => l.id === shared!.id)

  const checks: [string, boolean, string][] = [
    ["own failed lecture carries its error", mineFailed?.generationError?.startsWith("404") === true, String(mineFailed?.generationError)],
    ["...and reports no tutorial", mineFailed?.hasTutorial === false, String(mineFailed?.hasTutorial)],
    ["...and no failed files (it is a scenario)", mineFailed?.hasFailedFiles === false, String(mineFailed?.hasFailedFiles)],
    ["a clean lecture has a null error", mineClean?.generationError === null, String(mineClean?.generationError)],
    ["the admin's shared lecture is visible", Boolean(theirShared), "not returned"],
    ["...but its error is HIDDEN from the student", theirShared?.generationError === null, String(theirShared?.generationError)],
  ]

  // The admin sees their own error on their own lecture.
  const asAdmin = await getUserLectures(admin.id)
  const ownShared = asAdmin.find((l) => l.id === shared!.id)
  checks.push([
    "the admin does see it on their own lecture",
    ownShared?.generationError === "admin-only provider detail",
    String(ownShared?.generationError),
  ])

  // A real lecture with a lesson still reports hasTutorial.
  const withLesson = asAdmin.find((l) => l.hasTutorial)
  checks.push(["an existing lesson still reads hasTutorial", Boolean(withLesson), "none found"])

  console.log()
  for (const [n, ok, d] of checks) console.log(`  ${ok ? "ok  " : "FAIL"}  ${n}${ok ? "" : `  — got ${d}`}`)
  const passed = checks.every(([, ok]) => ok)
  console.log(`\n${passed ? "PASS" : "FAIL"}\n`)
  process.exitCode = passed ? 0 : 1
}

try {
  await main()
} finally {
  // In `finally`, always: a crash must not leave test lectures behind.
  if (made.length) await db.delete(lectures).where(inArray(lectures.id, made))
  console.log(`cleaned up ${made.length} lecture(s).`)
  process.exit(process.exitCode ?? 0)
}
