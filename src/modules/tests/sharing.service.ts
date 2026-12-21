import { eq, and, or } from "drizzle-orm"
import { db } from "../../core/database/index.js"
import { testSessions, testQuestions } from "../../core/database/schema.js"
import { uniqueCopyName } from "../shares/permissions.js"
import { TestError } from "./errors.js"
import { getTestWithQuestions } from "./sessions.service.js"

export async function setTestShared(testId: string, isDefault: boolean) {
  const [updated] = await db
    .update(testSessions)
    .set({ isDefault })
    .where(eq(testSessions.id, testId))
    .returning()
  if (!updated) {
    throw new TestError("Test not found", "TEST_NOT_FOUND", 404)
  }
  return updated
}

/**
 * Give this user their own copy of an admin template, and return it.
 *
 * The `isDefault` guard is this path's whole authorisation: the template is public, so
 * anyone signed in may take it. A privately shared test does not come through here — the
 * recipient is handed their copy the moment they accept, by `copyTestForUser` below.
 */
export async function startSharedTest(templateId: string, userId: string) {
  const [template] = await db
    .select({ id: testSessions.id, userId: testSessions.userId })
    .from(testSessions)
    .where(and(eq(testSessions.id, templateId), eq(testSessions.isDefault, true)))
    .limit(1)
  if (!template) {
    throw new TestError("Test not found", "TEST_NOT_FOUND", 404)
  }
  return copyTestForUser(templateId, userId)
}

/**
 * Copy one test, questions and all, into a session of this user's own.
 *
 * The copy carries the questions and nothing else: userAnswer, score and feedback start
 * empty, so one person's attempt can never be seen or overwritten by another. Copying the
 * same source twice reopens the copy they already have rather than making a second.
 *
 * **Authorisation is the caller's.** Both callers have already established it — a public
 * template above, an accepted private share in `shares/service.ts` — and this function
 * checks none of its own.
 *
 * `lectureId` is carried over even when the recipient cannot open that lecture. Nothing
 * access-checks it (`getTestWithQuestions` reads only its name, which `name` already
 * embeds), and keeping it means the link is right if that lecture is later shared too.
 */
export async function copyTestForUser(sourceId: string, userId: string) {
  const [source] = await db
    .select()
    .from(testSessions)
    .where(eq(testSessions.id, sourceId))
    .limit(1)
  if (!source) {
    throw new TestError("Test not found", "TEST_NOT_FOUND", 404)
  }
  if (source.userId === userId) return source

  const [existing] = await db
    .select()
    .from(testSessions)
    .where(and(eq(testSessions.userId, userId), eq(testSessions.templateId, sourceId)))
    .limit(1)
  if (existing) return existing

  const questions = await db
    .select()
    .from(testQuestions)
    .where(eq(testQuestions.sessionId, sourceId))

  // (userId, name) is unique, so a recipient who already has a test of this name would
  // otherwise get a constraint error instead of the test.
  const mine = await db
    .select({ name: testSessions.name })
    .from(testSessions)
    .where(eq(testSessions.userId, userId))
  const name = uniqueCopyName(source.name, new Set(mine.map((row) => row.name)))

  return db.transaction(async (tx) => {
    const [copy] = await tx
      .insert(testSessions)
      .values({
        userId,
        lectureId: source.lectureId,
        name,
        difficulty: source.difficulty,
        subtest: source.subtest,
        // Copied with the subtest, or the taker's own session loses the label and a
        // two-skill template reads to them as "All skills".
        skills: source.skills,
        status: "pending",
        templateId: sourceId,
      })
      .returning()

    if (questions.length) {
      await tx.insert(testQuestions).values(
        questions.map((question) => ({
          sessionId: copy.id,
          subtest: question.subtest,
          questionType: question.questionType,
          question: question.question,
          passage: question.passage,
          situation: question.situation,
          options: question.options,
          correctAnswer: question.correctAnswer,
          // NOT the original's `audioKey`. A test owns its recordings under its own prefix
          // now (`core/tts/cache.ts#testAudioKeyFor`), so that key names the original's
          // folder: this copy would never play it anyway - `ensureAudioKey` recomputes the
          // key from THIS session's id, sees a mismatch and records its own. Carrying it
          // over would only leave a row naming the original's object, which is exactly what
          // `forgetUnusedAudio` reads as "still in use" - and that would make the original
          // owner's Regenerate audio silently do nothing.
          //
          // The cost: this copy records its passages once on first play, instead of reusing
          // the original's. Answers are not copied either.
          audioKey: null,
        })),
      )
    }
    return copy
  })
}
