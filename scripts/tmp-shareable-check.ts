/**
 * What the share picker is allowed to list, checked against the live database.
 *
 * Proves the list and the refusal agree: everything `listShareable` offers can actually be
 * shared, and the four things that cannot be — public, received, still generating, somebody
 * else's — are absent.
 */
import { eq } from "drizzle-orm"
import { db } from "../src/core/database/index.js"
import { contentShares, taxiExamSets, testSessions, user } from "../src/core/database/schema.js"
import * as shares from "../src/modules/shares/service.js"
import { setTestShared } from "../src/modules/tests/service.js"

const SHARER_EMAIL = "maxdbee.ub@gmail.com"
const RECIPIENT_EMAIL = "yetoro1254@fulldiets.com"
const TEST = "91dee71d-e272-4c19-9acd-feaf66eaf8ea"
const TAXI_SET = "23048c36-f4da-4245-b9d8-3e2412cf5a38"

const [sharer] = await db.select().from(user).where(eq(user.email, SHARER_EMAIL)).limit(1)
const [recipient] = await db.select().from(user).where(eq(user.email, RECIPIENT_EMAIL)).limit(1)
let failures = 0
const created: string[] = []
let testOfferId: string | null = null

function check(label: string, ok: boolean, detail = "") {
  if (!ok) failures += 1
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`)
}

try {
  const mine = await shares.listShareable(sharer.id)
  console.log(`sharer sees ${mine.lectures.length} lectures, ${mine.tests.length} tests, ${mine.taxiSets.length} taxi exams`)
  check("the list is not empty", mine.lectures.length + mine.tests.length + mine.taxiSets.length > 0)
  check("every row carries a name and a meta line",
    [...mine.lectures, ...mine.tests, ...mine.taxiSets].every((i) => i.name && i.meta))

  // Everything offered can really be shared: the strongest statement of the invariant.
  for (const [kind, list] of [["lecture", mine.lectures], ["test", mine.tests], ["taxi-set", mine.taxiSets]] as const) {
    for (const item of list) {
      try {
        const share = await shares.shareContent(sharer.id, {
          kind, contentId: item.id, email: RECIPIENT_EMAIL,
        })
        created.push(share.id)
        if (kind === "test") testOfferId = share.id
      } catch (err) {
        check(`offered ${kind} "${item.name}" is actually shareable`, false, (err as Error).message)
      }
    }
  }
  check("everything the picker offers was accepted by shareContent", created.length > 0,
    `${created.length} offers made`)

  // --- the exclusions ---
  const otherPersons = await shares.listShareable(recipient.id)
  check("it never lists somebody else's content",
    !otherPersons.tests.some((t) => t.id === TEST) && !otherPersons.taxiSets.some((s) => s.id === TAXI_SET))

  await setTestShared(TEST, true)
  check("a public test is left out",
    !(await shares.listShareable(sharer.id)).tests.some((t) => t.id === TEST))
  await setTestShared(TEST, false)
  check("and is back once it is private again",
    (await shares.listShareable(sharer.id)).tests.some((t) => t.id === TEST))

  // A set that is still generating has no questions to give.
  await db.update(taxiExamSets).set({ status: "generating" }).where(eq(taxiExamSets.id, TAXI_SET))
  check("a set that is not ready is left out",
    !(await shares.listShareable(sharer.id)).taxiSets.some((s) => s.id === TAXI_SET))
  await db.update(taxiExamSets).set({ status: "ready" }).where(eq(taxiExamSets.id, TAXI_SET))
  check("and is back once it is ready",
    (await shares.listShareable(sharer.id)).taxiSets.some((s) => s.id === TAXI_SET))

  // A test somebody shared with this account is not theirs to pass on.
  check("a test was offered, so the received-copy case can be checked", Boolean(testOfferId))
  const accepted = await shares.respondToShare(recipient.id, testOfferId!, true)
  check("accepting it gave them a session of their own", Boolean(accepted.openId))
  check("a test shared with you is not listed as yours to share",
    !(await shares.listShareable(recipient.id)).tests.some((t) => t.id === accepted.openId))
} finally {
  await setTestShared(TEST, false).catch(() => undefined)
  await db.update(taxiExamSets).set({ status: "ready" }).where(eq(taxiExamSets.id, TAXI_SET))
  for (const id of created) {
    const [row] = await db.select().from(contentShares).where(eq(contentShares.id, id)).limit(1)
    if (row?.copyId) await db.delete(testSessions).where(eq(testSessions.id, row.copyId))
    await db.delete(contentShares).where(eq(contentShares.id, id))
  }
  const left = await db.select({ id: contentShares.id }).from(contentShares)
  console.log(`\ncleanup: ${left.length} share rows left`)
  console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`)
}
process.exit(failures === 0 ? 0 : 1)
