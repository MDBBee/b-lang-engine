/**
 * End-to-end check of the generation-time warm, on rows this script creates and then
 * removes. Touches no existing test or question.
 *
 * Proves: `warmListeningAudio` enqueues a `tts-synthesize` job, the job records the right
 * total, a listening question's `audioKey` goes from null to a stored recording without
 * anyone pressing Play, and a reading question in the same test is left alone.
 *
 * Run: pnpm tsx scripts/tmp-warm-e2e.ts
 */
import { eq, inArray } from "drizzle-orm"
import { db } from "../src/core/database/index.js"
import { jobs, testQuestions, testSessions } from "../src/core/database/schema.js"
import { warmListeningAudio } from "../src/modules/tests/audio-warm.js"

/** Short, so the proof does not wait on a long synthesis. */
const PASSAGE = "Aino: Hyvää päivää. Pekka: Päivää, minne menette?"

async function main() {
  // Borrowed from an existing session purely to satisfy the user and lecture foreign keys.
  const [donor] = await db
    .select({ userId: testSessions.userId, lectureId: testSessions.lectureId })
    .from(testSessions)
    .limit(1)
  if (!donor) throw new Error("no test session to borrow a user and lecture from")

  const name = `warm-e2e ${Date.now()}`
  const [session] = await db
    .insert(testSessions)
    .values({
      userId: donor.userId,
      lectureId: donor.lectureId,
      name,
      subtest: "all",
      difficulty: "easy",
      status: "in_progress",
    })
    .returning()

  const inserted = await db
    .insert(testQuestions)
    .values([
      {
        sessionId: session!.id,
        subtest: "listening",
        questionType: "open_ended",
        question: "Mitä Pekka kysyy?",
        passage: PASSAGE,
        correctAnswer: "Minne he menevät.",
      },
      {
        sessionId: session!.id,
        subtest: "reading",
        questionType: "open_ended",
        question: "Reading question, must not be recorded.",
        passage: "Tämä on lukuteksti.",
        correctAnswer: "-",
      },
    ])
    .returning()

  const listeningId = inserted.find((q) => q.subtest === "listening")!.id
  const readingId = inserted.find((q) => q.subtest === "reading")!.id

  console.log(`\ncreated session ${session!.id} with 1 listening + 1 reading question`)
  console.log(`audioKey before: ${JSON.stringify(inserted.map((q) => q.audioKey))}\n`)

  warmListeningAudio({
    userId: donor.userId,
    testName: name,
    questions: inserted,
    sessionSubtest: "all",
  })

  // Polled because the whole point is that warming does not block its caller.
  const startedAt = Date.now()
  let audioKey: string | null = null
  while (Date.now() - startedAt < 120_000) {
    await new Promise((resolve) => setTimeout(resolve, 1000))
    const [row] = await db
      .select({ audioKey: testQuestions.audioKey })
      .from(testQuestions)
      .where(eq(testQuestions.id, listeningId))
    audioKey = row?.audioKey ?? null
    if (audioKey) break
  }

  const [readingRow] = await db
    .select({ audioKey: testQuestions.audioKey })
    .from(testQuestions)
    .where(eq(testQuestions.id, readingId))

  const [job] = await db
    .select({ type: jobs.type, status: jobs.status, label: jobs.label, total: jobs.total, result: jobs.result, error: jobs.error })
    .from(jobs)
    .where(eq(jobs.label, `Recording audio: ${name}`))

  console.log(`results`)
  console.log(`  waited:                 ${Date.now() - startedAt}ms`)
  console.log(`  listening audioKey:     ${audioKey ?? "STILL NULL"}`)
  console.log(`  reading audioKey:       ${readingRow?.audioKey ?? "null (correct)"}`)
  console.log(`  job:                    ${job ? `${job.type} / ${job.status}` : "NOT FOUND"}`)
  console.log(`  job total:              ${job?.total} (expect 1 — the reading question is excluded)`)
  console.log(`  job result:             ${JSON.stringify(job?.result)}`)
  console.log(`  job error:              ${job?.error ?? "none"}`)

  // Only the rows this script inserted.
  await db.delete(testQuestions).where(inArray(testQuestions.id, [listeningId, readingId]))
  await db.delete(testSessions).where(eq(testSessions.id, session!.id))
  if (job) await db.delete(jobs).where(eq(jobs.label, `Recording audio: ${name}`))
  console.log(`\ncleaned up the session, its 2 questions and the job row.\n`)

  const passed =
    Boolean(audioKey) && !readingRow?.audioKey && job?.status === "done" && job?.total === 1
  console.log(passed ? "PASS" : "FAIL")
  if (!passed) process.exitCode = 1
}

void main()
