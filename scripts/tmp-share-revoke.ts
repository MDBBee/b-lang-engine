/**
 * End-to-end check of the revocable share model, against the live database.
 *
 * For each of the three kinds: accept, use it, revoke, prove it stops working, re-share
 * and prove the recipient's work came back. Plus the regression that matters most — that
 * un-publishing a public template leaves the copies people already took alone.
 *
 * Everything it creates is deleted at the end.
 */
import { and, eq, inArray } from "drizzle-orm"
import { db } from "../src/core/database/index.js"
import {
  contentShares,
  taxiExamAttempts,
  testQuestions,
  testSessions,
  user,
} from "../src/core/database/schema.js"
import * as shares from "../src/modules/shares/service.js"
import { getUserLectures, verifyLectureAccess } from "../src/modules/lectures/service.js"
import {
  getTestWithQuestions,
  getUserTests,
  saveAnswers,
} from "../src/modules/tests/sessions.service.js"
import { setTestShared } from "../src/modules/tests/sharing.service.js"
import { AttemptService } from "../src/modules/taxi-exam/services/attempt.service.js"
import { getUserHistory } from "../src/modules/history/service.js"

const SHARER_EMAIL = "maxdbee.ub@gmail.com"
const RECIPIENT_EMAIL = "yetoro1254@fulldiets.com"
const LECTURE = "0d5a61ce-9b81-4990-a714-051c2d9fe038"
const TEST = "91dee71d-e272-4c19-9acd-feaf66eaf8ea"
const TAXI_SET = "23048c36-f4da-4245-b9d8-3e2412cf5a38"

const [sharer] = await db.select().from(user).where(eq(user.email, SHARER_EMAIL)).limit(1)
const [recipient] = await db.select().from(user).where(eq(user.email, RECIPIENT_EMAIL)).limit(1)
const attempts = new AttemptService()
const created: string[] = []
let copyId: string | null = null
let taxiAttemptId: string | null = null
let failures = 0

function check(label: string, ok: boolean, detail = "") {
  if (!ok) failures += 1
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`)
}

async function refuses(label: string, run: () => Promise<unknown>) {
  try {
    await run()
    check(label, false, "it was allowed")
  } catch (err) {
    check(label, true, (err as Error).message.slice(0, 40))
  }
}

async function offerAndAccept(kind: "lecture" | "test" | "taxi-set", contentId: string) {
  const offer = await shares.shareContent(sharer.id, { kind, contentId, email: RECIPIENT_EMAIL })
  if (!created.includes(offer.id)) created.push(offer.id)
  return { offer, result: await shares.respondToShare(recipient.id, offer.id, true) }
}

try {
  // ============ LECTURE: read, revoked, restored ============
  console.log("\n--- lecture ---")
  const lecture = await offerAndAccept("lecture", LECTURE)
  check("accepted lecture is readable", (await verifyLectureAccess(recipient.id, LECTURE)) === true)
  check(
    "accepted lecture is listed",
    (await getUserLectures(recipient.id)).some((l) => l.id === LECTURE),
  )

  check(
    "revoke reports revoked",
    (await shares.revokeShare(sharer.id, lecture.offer.id)) === "revoked",
  )
  check(
    "revoked lecture is unreadable",
    (await verifyLectureAccess(recipient.id, LECTURE)) === false,
  )
  check(
    "revoked lecture is not listed",
    !(await getUserLectures(recipient.id)).some((l) => l.id === LECTURE),
  )
  check(
    "the row survives the revoke, as revoked",
    (await shares.listNotifications(recipient.id)).notifications.find(
      (n) => n.id === lecture.offer.id,
    )?.status === "revoked",
  )
  check(
    "the sharer is not told their own revoke as news",
    (await shares.countUnread(sharer.id)).outgoing === 0,
  )
  await refuses("a revoked share cannot be accepted again", () =>
    shares.respondToShare(recipient.id, lecture.offer.id, true),
  )

  await offerAndAccept("lecture", LECTURE)
  check(
    "re-sharing restores read access",
    (await verifyLectureAccess(recipient.id, LECTURE)) === true,
  )

  // ============ TEST: answer, revoked, answers restored ============
  console.log("\n--- test ---")
  const test = await offerAndAccept("test", TEST)
  copyId = test.result.openId
  check("accepting a test gives the recipient a session of their own", Boolean(copyId))

  const session = await getTestWithQuestions(copyId!, recipient.id)
  check(
    "the recipient can read it",
    session.questions.length > 0,
    `${session.questions.length} questions`,
  )
  const first = session.questions[0]
  await saveAnswers(copyId!, recipient.id, [{ questionId: first.id, answer: "revoke-test-answer" }])
  const [answered] = await db
    .select({ userAnswer: testQuestions.userAnswer })
    .from(testQuestions)
    .where(eq(testQuestions.id, first.id))
  check("the recipient can write to it", answered.userAnswer === "revoke-test-answer")
  check(
    "it is in their own test list",
    (await getUserTests(recipient.id)).some((t) => t.id === copyId),
  )
  check(
    "it is in their history",
    (await getUserHistory(recipient.id, "mine")).lectureTests.some((t) => t.id === copyId),
  )

  check(
    "revoke reports revoked",
    (await shares.revokeShare(sharer.id, test.offer.id)) === "revoked",
  )
  await refuses("a revoked test cannot be read", () => getTestWithQuestions(copyId!, recipient.id))
  await refuses("a revoked test cannot be written to", () =>
    saveAnswers(copyId!, recipient.id, [{ questionId: first.id, answer: "after-revoke" }]),
  )
  check(
    "a revoked test is not listed",
    !(await getUserTests(recipient.id)).some((t) => t.id === copyId),
  )
  check(
    "a revoked test is not in the history",
    !(await getUserHistory(recipient.id, "mine")).lectureTests.some((t) => t.id === copyId),
  )

  const [stillThere] = await db
    .select({ userAnswer: testQuestions.userAnswer })
    .from(testQuestions)
    .where(eq(testQuestions.id, first.id))
  check("the answer itself was not destroyed", stillThere.userAnswer === "revoke-test-answer")

  const again = await offerAndAccept("test", TEST)
  check("re-sharing hands back the same session", again.result.openId === copyId)
  const restored = await getTestWithQuestions(copyId!, recipient.id)
  check(
    "the recipient's answer came back with it",
    restored.questions.find((q) => q.id === first.id)?.userAnswer === "revoke-test-answer",
  )

  // ============ TAXI SET: attempt in place, revoked ============
  console.log("\n--- taxi exam set ---")
  const taxi = await offerAndAccept("taxi-set", TAXI_SET)
  check(
    "accepting a set copies nothing",
    taxi.result.openId === TAXI_SET,
    `openId=${taxi.result.openId}`,
  )
  const sharedSet = await attempts.getTaxiExamSet(TAXI_SET, recipient.id)
  check("the recipient reads the original set", sharedSet.id === TAXI_SET)
  check(
    "the set list marks it shared",
    (await attempts.getTaxiExamSets(recipient.id)).find((s) => s.id === TAXI_SET)?.shared === true,
  )
  const attempt = await attempts.startTaxiExamAttempt(TAXI_SET, recipient.id, 0)
  taxiAttemptId = attempt.id
  check(
    "the recipient can attempt it",
    attempt.userId === recipient.id && attempt.setId === TAXI_SET,
  )

  check(
    "revoke reports revoked",
    (await shares.revokeShare(sharer.id, taxi.offer.id)) === "revoked",
  )
  await refuses("a revoked set cannot be read", () =>
    attempts.getTaxiExamSet(TAXI_SET, recipient.id),
  )
  await refuses("a revoked set cannot be answered", () =>
    attempts.updateTaxiExamAttempt(taxiAttemptId!, recipient.id, {
      action: "position",
      currentQuestionIndex: 1,
    }),
  )
  check(
    "a revoked set is not listed",
    !(await attempts.getTaxiExamSets(recipient.id)).some((s) => s.id === TAXI_SET),
  )
  check(
    "its attempt is not in the history",
    !(await getUserHistory(recipient.id, "mine")).taxiExamHistory.some((t) => t.setId === TAXI_SET),
  )
  const [attemptRow] = await db
    .select()
    .from(taxiExamAttempts)
    .where(eq(taxiExamAttempts.id, taxiAttemptId))
  check("the attempt itself was not destroyed", Boolean(attemptRow))

  // ============ REGRESSION: a public template's copies are untouched ============
  console.log("\n--- public template regression ---")
  await setTestShared(TEST, true)
  const publicCopy = await (
    await import("../src/modules/tests/sharing.service.js")
  ).startSharedTest(TEST, recipient.id)
  check("a public template can still be taken", publicCopy.userId === recipient.id)
  await setTestShared(TEST, false)
  const visibleAfter = await getUserTests(recipient.id)
  check(
    "un-publishing leaves the copy people took alone",
    visibleAfter.some((t) => t.id === publicCopy.id),
    `copy ${publicCopy.id} visible=${visibleAfter.some((t) => t.id === publicCopy.id)}`,
  )
} finally {
  // --- clean up ---
  await setTestShared(TEST, false).catch(() => undefined)
  await db.delete(contentShares).where(inArray(contentShares.id, created))
  if (taxiAttemptId) await db.delete(taxiExamAttempts).where(eq(taxiExamAttempts.id, taxiAttemptId))
  // Every session the recipient holds against this template: the share copy and the
  // public-template copy the regression check took.
  await db
    .delete(testSessions)
    .where(and(eq(testSessions.userId, recipient.id), eq(testSessions.templateId, TEST)))
  const left = await db.select({ id: contentShares.id }).from(contentShares)
  const sessionsLeft = await db
    .select({ id: testSessions.id })
    .from(testSessions)
    .where(and(eq(testSessions.userId, recipient.id), eq(testSessions.templateId, TEST)))
  console.log(
    `\ncleanup: ${left.length} share rows left, ${sessionsLeft.length} recipient sessions left`,
  )
  console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`)
}
process.exit(failures === 0 ? 0 : 1)
