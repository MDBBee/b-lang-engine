/**
 * The "Privately shared" flags and filters, against the live database.
 *
 * Proves both directions are reported on all three kinds, that they clear on revoke, that
 * the history's new "private" source returns exactly those rows, and — the regression that
 * matters — that "mine" no longer quietly contains content somebody shared with you.
 *
 * **It never touches a share that already exists.** Real shares made in the app live in
 * this table; the script records them first, shares with a different account, and deletes
 * only its own rows.
 */
import { eq, inArray } from "drizzle-orm"
import { db } from "../src/core/database/index.js"
import { contentShares, testSessions, user } from "../src/core/database/schema.js"
import * as shares from "../src/modules/shares/service.js"
import { getUserLectures } from "../src/modules/lectures/service.js"
import { getUserTests } from "../src/modules/tests/service.js"
import { AttemptService } from "../src/modules/taxi-exam/services/attempt.service.js"
import { getUserHistory } from "../src/modules/history/service.js"

const SHARER_EMAIL = "maxdbee.ub@gmail.com"
// Deliberately not the account shares are made to by hand in the app.
const RECIPIENT_EMAIL = "info@bobbyugbebor.com"
const LECTURE = "0d5a61ce-9b81-4990-a714-051c2d9fe038"
const TEST = "91dee71d-e272-4c19-9acd-feaf66eaf8ea"
const TAXI_SET = "23048c36-f4da-4245-b9d8-3e2412cf5a38"

const [sharer] = await db.select().from(user).where(eq(user.email, SHARER_EMAIL)).limit(1)
const [recipient] = await db.select().from(user).where(eq(user.email, RECIPIENT_EMAIL)).limit(1)
const attempts = new AttemptService()
const created: string[] = []
let copyId: string | null = null
let failures = 0

const preExisting = new Set(
  (await db.select({ id: contentShares.id }).from(contentShares)).map((row) => row.id),
)
console.log(`${preExisting.size} share row(s) already exist; left untouched\n`)

function check(label: string, ok: boolean, detail = "") {
  if (!ok) failures += 1
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`)
}

async function offerAndAccept(kind: "lecture" | "test" | "taxi-set", contentId: string) {
  const offer = await shares.shareContent(sharer.id, { kind, contentId, email: RECIPIENT_EMAIL })
  if (!created.includes(offer.id)) created.push(offer.id)
  return { offer, result: await shares.respondToShare(recipient.id, offer.id, true) }
}

/** The lecture library's own "My lectures" rule, mirrored. */
const isMine = (l: { isDefault: boolean; sharedWithMe?: boolean }) => !l.isDefault && !l.sharedWithMe

try {
  // The test and the set carry the revoke assertions: the lecture may be shared with
  // somebody else by hand, so a flag that stays true afterwards would be correct there.
  check("the test starts unshared by this user",
    (await getUserTests(sharer.id)).find((t) => t.id === TEST)?.sharedByMe === false)
  check("the taxi set starts unshared by this user",
    (await attempts.getTaxiExamSets(sharer.id)).find((s) => s.id === TAXI_SET)?.sharedByMe === false)

  // --- share all three, then check both sides ---
  const lectureShare = await offerAndAccept("lecture", LECTURE)
  const testShare = await offerAndAccept("test", TEST)
  copyId = testShare.result.openId
  const taxiShare = await offerAndAccept("taxi-set", TAXI_SET)

  const sharerLectures = await getUserLectures(sharer.id)
  check("sharer: lecture says sharedByMe",
    sharerLectures.find((l) => l.id === LECTURE)?.sharedByMe === true)
  check("sharer: lecture does not say sharedWithMe",
    sharerLectures.find((l) => l.id === LECTURE)?.sharedWithMe === false)
  check("sharer: test says sharedByMe",
    (await getUserTests(sharer.id)).find((t) => t.id === TEST)?.sharedByMe === true)

  const sharerSets = await attempts.getTaxiExamSets(sharer.id)
  check("sharer: taxi set says sharedByMe",
    sharerSets.find((s) => s.id === TAXI_SET)?.sharedByMe === true)
  check("sharer: taxi set does not say sharedWithMe",
    sharerSets.find((s) => s.id === TAXI_SET)?.sharedWithMe === false)

  const recipientLectures = await getUserLectures(recipient.id)
  check("recipient: lecture says sharedWithMe",
    recipientLectures.find((l) => l.id === LECTURE)?.sharedWithMe === true)
  check("recipient: their test copy says sharedWithMe",
    (await getUserTests(recipient.id)).find((t) => t.id === copyId)?.sharedWithMe === true)
  check("recipient: taxi set says sharedWithMe",
    (await attempts.getTaxiExamSets(recipient.id)).find((s) => s.id === TAXI_SET)?.sharedWithMe === true)
  check("the set screen itself says sharedWithMe",
    (await attempts.getTaxiExamSet(TAXI_SET, recipient.id)).sharedWithMe === true)

  // --- the regression: "mine" must not swallow somebody else's content ---
  check('"mine" excludes a lecture shared with you',
    !recipientLectures.filter(isMine).some((l) => l.id === LECTURE))
  check('"mine" still includes your own lecture',
    sharerLectures.filter(isMine).some((l) => l.id === LECTURE))

  // --- history: the new source ---
  const recipientPrivate = await getUserHistory(recipient.id, "private")
  check("history private: includes the shared test copy",
    recipientPrivate.lectureTests.some((t) => t.id === copyId))
  check("history private: every row it returns is in fact shared",
    recipientPrivate.lectureTests.every((t) => t.sharedWithMe || t.sharedByMe)
    && recipientPrivate.taxiExamHistory.every((t) => t.sharedWithMe || t.sharedByMe),
    `${recipientPrivate.lectureTests.length} tests, ${recipientPrivate.taxiExamHistory.length} attempts`)
  check("history mine: excludes the shared test copy",
    !(await getUserHistory(recipient.id, "mine")).lectureTests.some((t) => t.id === copyId))
  check("history private: the sharer sees their own shared-out test",
    (await getUserHistory(sharer.id, "private")).lectureTests.some((t) => t.id === TEST && t.sharedByMe))
  check("history public: no taxi attempts, since no set is ever public",
    (await getUserHistory(sharer.id, "public")).taxiExamHistory.length === 0)

  // --- revoke clears both sides ---
  await shares.revokeShare(sharer.id, lectureShare.offer.id)
  await shares.revokeShare(sharer.id, testShare.offer.id)
  await shares.revokeShare(sharer.id, taxiShare.offer.id)

  check("revoke clears sharedByMe on the test",
    (await getUserTests(sharer.id)).find((t) => t.id === TEST)?.sharedByMe === false)
  check("revoke clears sharedByMe on the taxi set",
    (await attempts.getTaxiExamSets(sharer.id)).find((s) => s.id === TAXI_SET)?.sharedByMe === false)
  check("revoke removes the lecture from this recipient's list",
    !(await getUserLectures(recipient.id)).some((l) => l.id === LECTURE))
  check("revoke empties this recipient's private history",
    (await getUserHistory(recipient.id, "private")).lectureTests.length === 0)
} finally {
  const mine = created.filter((id) => !preExisting.has(id))
  if (mine.length) await db.delete(contentShares).where(inArray(contentShares.id, mine))
  if (copyId) await db.delete(testSessions).where(eq(testSessions.id, copyId))
  const left = await db.select({ id: contentShares.id }).from(contentShares)
  const strays = left.filter((row) => !preExisting.has(row.id)).length
  console.log(`\ncleanup: ${strays} stray row(s); ${preExisting.size} pre-existing row(s) left as found`)
  console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`)
}
process.exit(failures === 0 ? 0 : 1)
